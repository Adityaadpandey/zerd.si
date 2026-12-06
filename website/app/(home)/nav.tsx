import Link from "next/link";
import Logo from "./logo";
import InstallButton from "./install-button";

// A floating glass bar over the page.
export default function Nav({ repo }: { repo: string }) {
  return (
    <header className="nav">
      <div className="nav-wrap">
        <div className="nav-pill">
          <Logo />
          <nav aria-label="Main">
            {/* Prefetching these routes loads their CSS, which the landing page never uses and the
                browser then warns about. The links are still normal links; they just fetch on click. */}
            <Link href="/how-it-works" prefetch={false}>How it works</Link>
            <Link href="/proof" prefetch={false}>Proof</Link>
            <Link href="/agent" prefetch={false}>Hire the agent</Link>
            <Link href="/docs/quickstart" prefetch={false}>Docs</Link>
            <a href={`https://github.com/${repo}`}>GitHub</a>
          </nav>
          <InstallButton />
        </div>
      </div>
    </header>
  );
}
