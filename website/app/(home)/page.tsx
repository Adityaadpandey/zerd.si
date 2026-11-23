import type { Metadata } from "next";
import Link from "next/link";
import { latestRelease } from "@/lib/latest";
import { JsonLd } from "@/lib/jsonld";
import CopyCmd from "./copy-cmd";
import Demo from "./demo";
import Models from "./models";
import Receipt from "./receipt";
import { Arrow } from "./icons";
import { FAQ } from "@/lib/faq";
import { DESCRIPTION, HOME_TITLE, NAME, SITE } from "@/lib/site";

// The homepage states its own canonical and robots. It used to inherit them from the root layout, but a
// global `canonical: "/"` also landed on the 404 page, telling Google the 404 was another copy of the
// homepage. A global `index, follow` did the same thing to the 404's robots tags, which is how a 404
// ended up looking indexable.
export const metadata: Metadata = {
  title: HOME_TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/" },
  robots: { index: true, follow: true, googleBot: { "max-snippet": -1, "max-image-preview": "large" } },
  openGraph: { type: "website", siteName: NAME, locale: "en_US", url: SITE, title: HOME_TITLE, description: DESCRIPTION },
  twitter: { card: "summary_large_image", title: HOME_TITLE, description: DESCRIPTION },
};

const WIN = "irm https://www.zerd.si/install.ps1 | iex";
const INSTALL = "curl -fsSL https://www.zerd.si/install.sh | sh";

// The hero sells an outcome, not a feature list. A buyer is not shopping for "a second AI reviews
// the diff" — they are shopping for less code to read and fewer bugs reaching production. So the
// headline names the job, the proof line names the number, and the three claims say what zerd does
// that the other terminal agents do not.
const CLAIMS: [string, string][] = [
  ["It runs your tests", "The checks for the files it changed, then it fixes what it broke."],
  ["A second model reviews the diff", "Then a verifier tries to prove each finding wrong."],
  ["You get a receipt", "What ran, what passed, what it couldn’t check."],
];

export default async function Home() {
  const rel = await latestRelease();
  return (
    <main>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "FAQPage",
          "@id": `${SITE}/#faq`,
          url: SITE,
          isPartOf: { "@id": `${SITE}/#site` },
          mainEntity: FAQ.map(([q, a]) => ({
            "@type": "Question",
            name: q,
            acceptedAnswer: { "@type": "Answer", text: a },
            // Marks the question as one a voice assistant should read out, for the answers that are a
            // single spoken sentence.
            speakable: { "@type": "SpeakableSpecification", cssSelector: ["details summary"] },
          })),
        }}
      />

      {/* The hero has to sell the job in one screen: what does this save me, and can I trust it? So
          the outcome, the proof number, the install command, the receipt and the three claims are all
          above the fold. No scroll, no animation, no film. */}
      <section className="hero wrap" id="top">
        <div className="hero-copy">
          <p className="eyebrow">The terminal coding agent that proves its work</p>
          <h1>Ship the change. Skip the review you did not have to do.</h1>
          <p className="lede">
            zerd edits your code, then proves the edit: it runs your tests, a second model reviews the
            diff, and every file it names is looked up on disk. You get a receipt, not a claim.
          </p>
          <p className="hero-proof">
            <b>12</b> real bugs found where Claude Code found <b>3</b>. <Link href="/proof">See the run</Link>
          </p>
          <div className="hero-install">
            <CopyCmd cmd={INSTALL} winCmd={WIN} />
          </div>
          <p className="hero-links">
            <Link href="/docs/quickstart">Get started</Link>
            <Link href="/how-it-works">How it works</Link>
            <Link href="/proof">See the proof</Link>
            {rel && <span>v{rel.version}</span>}
          </p>
        </div>
        <div className="hero-art">
          <Receipt />
          <p className="hero-fine">
            <span className="hero-fine-h">The receipt</span>
            Every run ends with evidence: what ran, what passed, what a second model found, and what
            it could not verify. Two of the claims were unverifiable — it says so.
          </p>
        </div>
        <ul className="hero-claims">
          {CLAIMS.map(([t, d], i) => (
            <li key={t}>
              <span className="claim-n">{String(i + 1).padStart(2, "0")}</span>
              <h3>{t}</h3>
              <p>{d}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="sec wrap receipt-sec" id="receipt" aria-labelledby="receipt-h">
        <div className="sec-head">
          <h2 id="receipt-h">Six checks, one outcome, and what nobody could check</h2>
          <p>Everything zerd does runs on its own after the edit. This is what comes back.</p>
        </div>
        <div className="receipt-side">
          <p className="receipt-note">
            The same receipt the hero shows, printed in full. <Link href="/how-it-works">How each check
            works</Link>
          </p>
        </div>
      </section>

      <section className="sec wrap recording-sec" id="recording" aria-labelledby="recording-h">
        <div className="sec-head">
          <h2 id="recording-h">Watch it work</h2>
          <p>The real binary, on a real project. Not scripted.</p>
        </div>
        <Demo />
      </section>

      <section className="sec wrap teaser-sec" id="proof" aria-labelledby="proof-h">
        <h2 id="proof-h">We tested it against Claude Code.</h2>
        <p>Same payments service, same 15 attacks. zerd found 12 real bugs on a real database.</p>
        <Link className="teaser-link" href="/proof">See the proof <Arrow /></Link>
      </section>

      <section className="sec wrap compare-sec" id="compare" aria-labelledby="compare-h">
        <div className="sec-head">
          <h2 id="compare-h">What the others don’t do</h2>
        </div>
        <div className="compare-table">
          <div className="compare-row compare-head">
            <span>After the AI edits your files</span>
            <span className="z">zerd</span>
            <span>Claude Code</span>
            <span>Aider</span>
            <span>Codex CLI</span>
          </div>
          {[
            ["Runs checks on the changed files", "Yes", "No", "When configured", "No"],
            ["A second model reviews the diff", "Yes, plus a verifier", "On request", "No", "On request"],
            ["Looks up every path it mentions", "Yes", "No", "No", "No"],
            ["Choice of model providers", "15, with failover", "Claude only", "Many", "OpenAI only"],
          ].map(([what, z, c, a, x]) => (
            <div className="compare-row" key={what}>
              <span>{what}</span>
              <span className="z">{z}</span>
              <span>{c}</span>
              <span>{a}</span>
              <span>{x}</span>
            </div>
          ))}
        </div>
        <p className="caveat">
          One project, one run each. This measures how deeply each tool verified, not which model is
          better. <Link href="/docs/compare">The full comparison</Link>
        </p>
      </section>

      <section className="sec wrap install-sec" id="install" aria-labelledby="install-h">
        <div className="sec-head">
          <h2 id="install-h">Try it on one small change</h2>
          <p>One file, about two minutes. /undo puts it back.</p>
        </div>
        <CopyCmd cmd={INSTALL} winCmd={WIN} />
        <Models />
        <p className="hero-links">
          <Link href="/docs/quickstart">Get started</Link>
          <Link href="/how-it-works">How it works</Link>
          {rel && <span>v{rel.version}</span>}
        </p>
      </section>

      <section className="sec wrap faq-sec" id="faq" aria-labelledby="faq-h">
        <div className="sec-head">
          <h2 id="faq-h">Questions</h2>
        </div>
        <div className="faq-list">
          {FAQ.map(([q, a]) => (
            <details key={q}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </section>
    </main>
  );
}
