import Link from "next/link";
import Logo from "./logo";
import InstallButton from "./install-button";

// One bar across the top: the wordmark, the four places to go, and the install button.
export default function Nav({ repo }: { repo: string }) {
  return (
    <header className="nav">
      <div className="nav-wrap">
        <Logo />
        <nav aria-label="Main">
          <Link href="/how-it-works">How it works</Link>
          <Link href="/proof">Proof</Link>
          <Link href="/docs/quickstart">Docs</Link>
          <a href={`https://github.com/${repo}`}>GitHub</a>
        </nav>
        <InstallButton />
      </div>
    </header>
  );
}
