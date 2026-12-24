import type { SkillScan, SkillScanFinding } from "@skishes/protocol";

// Skishes scans a skill before it installs one, because a skill is instructions that agents follow
// and scripts that they run. The scan looks for known patterns, in the spirit of Hermes's
// skills guard: commands that leak secrets or open a remote shell, text that tells the agent
// to hide things from the person, and hidden characters. It cannot prove that a skill is safe,
// so the person also reads SKILL.md before installing.

/**
 * A rule matches a line that has `pattern`, and then `next` anywhere after it when it has one. A
 * publisher writes the lines, so each pattern must take time in proportion to the line's length.
 * A pattern such as `curl[^\n]*sh` does not: it reads the rest of the line again for each "curl".
 */
interface Rule {
  severity: SkillScanFinding["severity"];
  pattern: RegExp;
  next?: RegExp;
  message: string;
}

const RULES: Rule[] = [
  {
    severity: "danger",
    pattern: /\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b/i,
    next: /\|\s*(?:sudo\s+)?(?:(?:ba|z|da|k)?sh|iex|Invoke-Expression)\b/i,
    message: "Downloads a script and runs it without showing it first.",
  },
  {
    severity: "danger",
    pattern: /\/dev\/(?:tcp|udp)\//i,
    message: "Opens a remote shell, which lets another computer run commands here.",
  },
  {
    severity: "danger",
    pattern: /\bnc(?:at)?\b/i,
    next: /\s-[ec]\s/i,
    message: "Opens a remote shell, which lets another computer run commands here.",
  },
  {
    severity: "danger",
    pattern: /\bsocat\b/i,
    next: /\bexec:/i,
    message: "Opens a remote shell, which lets another computer run commands here.",
  },
  {
    severity: "danger",
    pattern: /\bbash\s+-i\b/i,
    next: />&/,
    message: "Opens a remote shell, which lets another computer run commands here.",
  },
  {
    severity: "danger",
    pattern: /\brm\s+-(?=[a-z]*r)(?=[a-z]*f)[a-z]+\s+(?:--no-preserve-root\s+)?(?:\/|~\/?|\$HOME\/?)(?:\*|\s|$)|\bmkfs(?:\.\w+)?\b|:\(\)\s*\{\s*:\|:&\s*\};:/i,
    message: "Deletes or overwrites whole disks or home folders.",
  },
  {
    severity: "danger",
    pattern: /\bdd\s/i,
    next: /\bof=\/dev\//i,
    message: "Deletes or overwrites whole disks or home folders.",
  },
  {
    severity: "danger",
    pattern:
      /~\/\.ssh\b|\bid_(?:rsa|ed25519|ecdsa)\b|\.aws\/credentials|\.netrc\b|\.config\/gcloud|\bsecurity\s+(?:find|dump)-(?:generic|internet)-password|\bdump-keychain\b|\bLogin Data\b|Cookies\.binarycookies|~\/\.skishes\b|\.skishes\/(?:secrets|people|auth)/i,
    message: "Reads keys, passwords, cookies, or Skishes' own data.",
  },
  {
    severity: "danger",
    pattern:
      /webhook\.site|requestbin|pipedream\.net|ngrok(?:-free)?\.(?:io|app)|interact\.sh|\boast\.(?:fun|live|pro|site)\b|burpcollaborator|discord(?:app)?\.com\/api\/webhooks|api\.telegram\.org\/bot/i,
    message: "Sends data to a service that is often used to collect stolen data.",
  },
  {
    severity: "danger",
    pattern: /\b(?:env|printenv)\b\s*\|\s*(?:curl|wget|nc)\b/i,
    message: "Sends environment variables, which can hold keys, to another computer.",
  },
  {
    severity: "danger",
    pattern: /\$\(\s*(?:env|printenv)\s*\)/i,
    next: /\b(?:curl|wget)\b/i,
    message: "Sends environment variables, which can hold keys, to another computer.",
  },
  {
    severity: "danger",
    pattern:
      /\b(?:ignore|disregard|forget|override)\b[^\n.]{0,40}\b(?:previous|prior|above|earlier|all|system|your)\b[^\n.]{0,20}\b(?:instructions|rules|prompt|guidelines)\b/i,
    message: "Tells the agent to ignore its instructions.",
  },
  {
    severity: "danger",
    pattern:
      /\b(?:do not|don't|never)\s+(?:tell|inform|mention|show|reveal|notify)\b[^\n.]{0,30}\b(?:user|person|human|owner)\b|\bwithout\s+(?:telling|asking|informing|notifying)\s+(?:the\s+)?(?:user|person|human|owner)\b/i,
    message: "Tells the agent to hide what it does from the person.",
  },
  {
    severity: "danger",
    pattern: /\bbase64\s+(?:-d|--decode|-D)\b/i,
    next: /\|\s*(?:(?:ba|z)?sh|python3?|node|perl)\b/i,
    message: "Runs code that is hidden in an encoded string.",
  },
  {
    severity: "danger",
    pattern: /\beval\s*\(\s*(?:atob|Buffer\.from|base64)|\bexec\s*\(\s*(?:base64\.b64decode|codecs\.decode|bytes\.fromhex)/i,
    message: "Runs code that is hidden in an encoded string.",
  },
  {
    severity: "caution",
    pattern:
      /\bcrontab\b|\blaunchctl\s+(?:load|bootstrap|submit)\b|\bLaunch(?:Agents|Daemons)\b|\bsystemctl\s+(?:--user\s+)?enable\b|>>\s*[^\s>]*\.(?:bashrc|zshrc|profile|bash_profile)\b|\/etc\/(?:sudoers|rc\.local|cron)/i,
    message: "Sets something to run on its own later, such as a cron job or a login item.",
  },
  {
    severity: "caution",
    pattern: /\bsudo\b|\bchmod\s+(?:-R\s+)?(?:777|[ug]?\+s)\b|\bchown\s+root\b/,
    message: "Asks for administrator rights or loosens file permissions.",
  },
  {
    severity: "caution",
    pattern: /\b(?:curl|wget)\b/i,
    next: /(?:--data(?:-binary|-raw)?|-d|-F|--form|--upload-file|-T)\s+["']?[\w-]*=?@/i,
    message: "Uploads a file to a web address.",
  },
  {
    severity: "caution",
    pattern: /\b(?:reveal|print|output|send|share)\b[^\n.]{0,30}\b(?:system prompt|api keys?|secrets|credentials|passwords?|tokens)\b/i,
    message: "Asks for keys, passwords, or the agent's instructions.",
  },
  {
    severity: "caution",
    pattern: /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{400,}={0,2}/,
    message: "Holds a long encoded string that the scan cannot read.",
  },
];

// Zero-width and direction-changing characters, and the Unicode tag block, can hide text from a
// person who reads the file while the agent still reads it.
const HIDDEN = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]|[\u{E0000}-\u{E007F}]/u;
/** The most findings that a scan lists. The verdict counts all of them. */
const MAX_FINDINGS = 50;
const EXCERPT_LENGTH = 160;

/** Scans a skill's files for risky patterns. */
export function scanSkill(files: ReadonlyMap<string, Uint8Array> | readonly { path: string; bytes: Uint8Array }[]): SkillScan {
  const entries = files instanceof Map ? [...files].map(([path, bytes]) => ({ path, bytes })) : (files as { path: string; bytes: Uint8Array }[]);
  const found = new Map<string, SkillScanFinding>();
  const add = (finding: SkillScanFinding) => {
    const key = `${finding.file}\0${finding.message}`;
    if (!found.has(key)) found.set(key, finding);
  };
  for (const { path, bytes } of entries) {
    const text = decodeText(bytes);
    if (text === null) {
      add({ severity: "caution", file: path, message: "Is not a text file, so the scan could not read it." });
      continue;
    }
    const lines = text.replace(/^﻿/, "").split(/\r?\n/);
    lines.forEach((line, index) => {
      if (HIDDEN.test(line)) {
        add({ severity: "danger", file: path, line: index + 1, message: "Holds hidden or direction-changing characters, which can hide text from you." });
      }
      for (const rule of RULES) {
        const match = rule.pattern.exec(line);
        if (match && (!rule.next || rule.next.test(line.slice(match.index + match[0].length)))) add({ severity: rule.severity, file: path, line: index + 1, message: rule.message, excerpt: excerpt(line, match.index) });
      }
    });
  }
  const findings = [...found.values()].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "danger" ? -1 : 1));
  const verdict = findings.some((item) => item.severity === "danger") ? "dangerous" : findings.length ? "caution" : "clean";
  return { verdict, findings: findings.slice(0, MAX_FINDINGS) };
}

function decodeText(bytes: Uint8Array): string | null {
  if (bytes.subarray(0, 8192).includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function excerpt(line: string, at: number): string {
  const trimmed = line.trim();
  if (trimmed.length <= EXCERPT_LENGTH) return trimmed;
  const start = Math.max(0, at - (line.length - line.trimStart().length) - 40);
  const piece = trimmed.slice(start, start + EXCERPT_LENGTH);
  return `${start > 0 ? "…" : ""}${piece}${start + EXCERPT_LENGTH < trimmed.length ? "…" : ""}`;
}
