import type { SkillScan } from "@skishes/protocol";

/** What the scan's verdict means, for something that the person is about to install. */
function verdictText(verdict: SkillScan["verdict"], noun: string, readFirst: string): { title: string; body: string } {
  if (verdict === "clean") {
    return {
      title: "The scan found no risky patterns.",
      body: `The scan looks for known risky patterns, so it cannot prove that a ${noun} is safe. ${readFirst}`,
    };
  }
  if (verdict === "caution") {
    return {
      title: "The scan found things to check.",
      body: `These can be normal for a ${noun} that runs commands. Make sure that each one fits what the ${noun} says it does.`,
    };
  }
  return {
    title: "The scan found patterns that can harm this computer or leak your data.",
    body: `Go on only if you trust where this ${noun} came from and you understand each finding.`,
  };
}

/** Skishes' scan of files before the person installs them, such as a skill or an MCP server. */
export function ScanResult({ scan, noun, readFirst }: { scan: SkillScan; noun: string; readFirst: string }) {
  const verdict = verdictText(scan.verdict, noun, readFirst);
  return (
    <div className={`skill-scan ${scan.verdict}`} role="status">
      <strong>{verdict.title}</strong>
      <span>{verdict.body}</span>
      {scan.findings.length > 0 && (
        <ul>
          {scan.findings.map((finding, index) => (
            <li key={index} className={finding.severity}>
              <span className="skill-scan-where">
                {finding.file}
                {finding.line ? `:${finding.line}` : ""}
              </span>{" "}
              {finding.message}
              {finding.excerpt && <code>{finding.excerpt}</code>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
