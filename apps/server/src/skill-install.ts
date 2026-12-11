import type { InstallSkillRequest, SkillDetail, SkillPreview, SkillPreviewResult, SkillScan, SkillSearchResponse, SkillSource } from "@skishes/protocol";
import { scanSkill } from "./skill-scan.ts";
import type { SkillSources } from "./skill-sources.ts";
import { type PreparedSkill, prepareSkill, SKILL_FILE, SkillError, type SkillLibrary, type SkillUpload } from "./skills.ts";

// Installing is two steps, so that the person sees the scan and the skill before anything is
// saved: preview fetches or receives the files, checks and scans them, and holds them for a
// while; install saves the held copy. The person starts both steps.

const HOLD_MS = 15 * 60_000;
const HELD_PER_PERSON = 5;

interface Held {
  personId: string;
  skill: PreparedSkill;
  scan: SkillScan;
  source?: Omit<SkillSource, "hash" | "installedAt">;
  expiresAt: number;
}

export class SkillInstaller {
  private readonly held = new Map<string, Held>();

  constructor(
    private readonly library: SkillLibrary,
    private readonly sources: SkillSources,
    private readonly now: () => number = Date.now,
  ) {}

  /** Fetches the skill that a source names and scans it, or lists the skills to pick from. */
  async previewSource(personId: string, input: string): Promise<SkillPreviewResult> {
    const resolved = await this.sources.resolve(input);
    if (resolved.kind === "choices") return resolved;
    const skill = prepareSkill(resolved.skill.files, { skip: resolved.skill.skip ?? [] });
    return { kind: "preview", preview: this.hold(personId, skill, resolved.skill.source) };
  }

  /** Checks and scans an uploaded folder or SKILL.md file. */
  previewUpload(personId: string, uploads: readonly SkillUpload[]): SkillPreviewResult {
    return { kind: "preview", preview: this.hold(personId, prepareSkill(uploads)) };
  }

  /** Saves a held skill, and records its source. */
  install(personId: string, request: InstallSkillRequest): SkillDetail {
    this.prune();
    const held = this.held.get(request.id);
    if (!held || held.personId !== personId) {
      throw new SkillError("That preview has expired. Find the skill again to install it.", 410);
    }
    if (held.scan.verdict === "dangerous" && !request.acceptRisk) {
      throw new SkillError("The scan found dangerous patterns in this skill. Confirm that you want to install it anyway.", 409);
    }
    const installed = this.library.install(personId, held.skill, {
      replace: request.replace ?? false,
      ...(held.source ? { source: { ...held.source, hash: held.skill.hash, installedAt: this.now() } } : {}),
    });
    this.held.delete(request.id);
    return installed;
  }

  search(query: string): Promise<SkillSearchResponse> {
    return this.sources.search(query);
  }

  private hold(personId: string, skill: PreparedSkill, source?: Omit<SkillSource, "hash" | "installedAt">): SkillPreview {
    this.prune();
    const mine = [...this.held].filter(([, item]) => item.personId === personId);
    for (const [id] of mine.slice(0, Math.max(0, mine.length - HELD_PER_PERSON + 1))) this.held.delete(id);
    const id = crypto.randomUUID();
    const scan = scanSkill(skill.files);
    this.held.set(id, { personId, skill, scan, ...(source ? { source } : {}), expiresAt: this.now() + HOLD_MS });
    const name = skill.parsed.name;
    const existing = this.library.get(personId, name);
    const installed = existing ? this.library.source(personId, name) : null;
    return {
      id,
      name,
      description: skill.parsed.description,
      content: skill.content,
      files: [...skill.files]
        .map(([path, bytes]) => ({ path, size: bytes.byteLength }))
        .sort((a, b) => Number(b.path === SKILL_FILE) - Number(a.path === SKILL_FILE) || a.path.localeCompare(b.path)),
      scan,
      ...(source ? { source: { ...source, hash: skill.hash, installedAt: 0 } } : {}),
      existing: existing !== null,
      unchanged: installed !== null && source !== undefined && installed.ref === source.ref && installed.hash === skill.hash,
    };
  }

  private prune(): void {
    const now = this.now();
    for (const [id, item] of this.held) if (item.expiresAt <= now) this.held.delete(id);
  }
}
