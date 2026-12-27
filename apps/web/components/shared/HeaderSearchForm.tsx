import AiSearchBar from "@/components/shared/AiSearchBar";

// Shared top-navigation search bar — delegates to AiSearchBar so every search
// surface in the buyer portal and /newdashboard displays the AI indicator and
// live autosuggestions while preserving the existing /products?q= routing
// (which automatically redirects to /sourcing?q= when no direct products match).
export default function HeaderSearchForm({ className = "" }: { className?: string }) {
  return <AiSearchBar variant="header" className={className} />;
}
