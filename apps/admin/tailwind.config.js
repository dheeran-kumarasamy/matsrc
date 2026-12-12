const baseConfig = require("@matsrc/config/tailwind.config");

/** @type {import('tailwindcss').Config} */
module.exports = {
  ...baseConfig,
  content: [
    "./app/**/*.{js,ts,jsx,tsx}",
    "./components/**/*.{js,ts,jsx,tsx}",
    "../../packages/ui/*.{js,ts,jsx,tsx}",
    "../../packages/ui/{src,components}/**/*.{js,ts,jsx,tsx}",
    "!../../packages/ui/node_modules/**",
  ],
};