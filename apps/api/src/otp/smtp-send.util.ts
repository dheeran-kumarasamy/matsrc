import * as net from "net";
import * as tls from "tls";

export type SmtpSendResult = { ok: true } | { ok: false; error: string };

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

async function createSmtpSocket(host: string, port: number): Promise<net.Socket | tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    if (port === 465) {
      const sock = tls.connect({ host, port, servername: host }, () => {
        sock.off("error", onError);
        resolve(sock);
      });
      sock.setTimeout(5000, () => sock.destroy(new Error("SMTP TLS timeout")));
      sock.once("error", onError);
      return;
    }

    const sock = net.createConnection({ host, port }, () => {
      sock.off("error", onError);
      resolve(sock);
    });
    sock.setTimeout(5000, () => sock.destroy(new Error("SMTP connect timeout")));
    sock.once("error", onError);
  });
}

function createLineReader(socket: net.Socket | tls.TLSSocket) {
  let buffer = "";
  const waiters: Array<(line: string) => void> = [];

  const onData = (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let idx = buffer.indexOf("\n");
    while (idx !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, "");
      buffer = buffer.slice(idx + 1);
      const next = waiters.shift();
      if (next) next(line);
      idx = buffer.indexOf("\n");
    }
  };
  socket.on("data", onData);

  async function readResponse(): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = [];
    while (true) {
      const line = await new Promise<string>((resolve, reject) => {
        const cleanup = () => {
          socket.off("error", onErr);
          socket.off("close", onClose);
        };
        const onErr = (e: Error) => {
          cleanup();
          reject(e);
        };
        const onClose = () => {
          cleanup();
          reject(new Error("SMTP connection closed unexpectedly"));
        };
        socket.once("error", onErr);
        socket.once("close", onClose);
        if (buffer.includes("\n")) {
          const idx = buffer.indexOf("\n");
          const ready = buffer.slice(0, idx).replace(/\r$/, "");
          buffer = buffer.slice(idx + 1);
          cleanup();
          resolve(ready);
          return;
        }
        waiters.push((l) => {
          cleanup();
          resolve(l);
        });
      });

      lines.push(line);
      if (/^\d{3} /.test(line)) {
        return { code: Number(line.slice(0, 3)), lines };
      }
    }
  }

  return { readResponse, detach: () => socket.off("data", onData) };
}

async function sendSmtpCommand(
  socket: net.Socket | tls.TLSSocket,
  reader: ReturnType<typeof createLineReader>,
  command: string,
  expectedCodes: number[]
) {
  socket.write(`${command}\r\n`);
  const resp = await reader.readResponse();
  if (!expectedCodes.includes(resp.code)) {
    throw new Error(`SMTP command failed (${resp.code}): ${resp.lines.join(" | ")}`);
  }
  return resp;
}

export async function sendPlainTextEmailViaSmtp(params: {
  toEmail: string;
  subject: string;
  lines: string[];
  env?: NodeJS.ProcessEnv;
}): Promise<SmtpSendResult> {
  const env = params.env ?? process.env;
  const isProd = env.VERCEL_ENV === "production" || (env.NODE_ENV === "production" && env.VERCEL_ENV !== "preview");
  const host = env.SMTP_HOST?.trim();
  const port = Number(env.SMTP_PORT || 587);
  const username = env.SMTP_USERNAME?.trim();
  const password = env.SMTP_PASSWORD?.trim();
  const fromEmail = sanitizeHeaderValue(env.SES_FROM_EMAIL?.trim() || "noreply@buildohub.in");
  const safeTo = sanitizeHeaderValue(params.toEmail);
  const safeSubject = sanitizeHeaderValue(params.subject);

  if (!host || !username || !password) {
    if (isProd) {
      return { ok: false, error: "SMTP credentials are not configured in production" };
    }
    return { ok: true };
  }

  let socket: net.Socket | tls.TLSSocket | null = null;
  try {
    socket = await createSmtpSocket(host, port);
    let reader = createLineReader(socket);

    const greeting = await reader.readResponse();
    if (greeting.code !== 220) {
      throw new Error(`Unexpected SMTP greeting ${greeting.code}`);
    }

    await sendSmtpCommand(socket, reader, "EHLO buildohub.in", [250]);

    if (port !== 465) {
      await sendSmtpCommand(socket, reader, "STARTTLS", [220]);
      reader.detach();
      socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
        const tlsSock = tls.connect({ socket: socket as net.Socket, servername: host }, () => resolve(tlsSock));
        tlsSock.once("error", reject);
      });
      reader = createLineReader(socket);
      await sendSmtpCommand(socket, reader, "EHLO buildohub.in", [250]);
    }

    await sendSmtpCommand(socket, reader, "AUTH LOGIN", [334]);
    await sendSmtpCommand(socket, reader, Buffer.from(username, "utf8").toString("base64"), [334]);
    await sendSmtpCommand(socket, reader, Buffer.from(password, "utf8").toString("base64"), [235]);

    await sendSmtpCommand(socket, reader, `MAIL FROM:<${fromEmail}>`, [250]);
    await sendSmtpCommand(socket, reader, `RCPT TO:<${safeTo}>`, [250, 251]);
    await sendSmtpCommand(socket, reader, "DATA", [354]);

    const body = [
      `From: BuildOHub <${fromEmail}>`,
      `To: <${safeTo}>`,
      `Subject: ${safeSubject}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      ...params.lines.map((line) => (line.startsWith(".") ? `.${line}` : line)),
      ".",
    ].join("\r\n");

    socket.write(`${body}\r\n`);
    const dataResp = await reader.readResponse();
    if (dataResp.code !== 250) {
      throw new Error(`SMTP DATA rejected (${dataResp.code})`);
    }
    await sendSmtpCommand(socket, reader, "QUIT", [221]).catch(() => {});
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to send SMTP email",
    };
  } finally {
    if (socket) socket.destroy();
  }
}

/**
 * Minimal dependency-free SMTP client over TLS (465) or STARTTLS (587)
 * compatible with AWS SES SMTP endpoints. Never logs OTP body or secrets.
 */
export async function sendOtpEmailViaSmtp(
  toEmail: string,
  otp: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<SmtpSendResult> {
  return sendPlainTextEmailViaSmtp({
    toEmail,
    subject: "Your BuildOHub verification code",
    lines: [
      `Your BuildOHub verification code is ${otp}.`,
      "It expires in 5 minutes. Never share this code with anyone.",
    ],
    env,
  });
}

