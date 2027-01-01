// WHERE THE CONTROL PLANE KEEPS WHAT A REVIEW IS ABOUT: <data.control>/pull-reviews/<account>/, never mounted anywhere. An
// attempt gets copies of a review's files, each read again and compared with the digest it was written down with.
//
//   reviews/<review>/<name>          the change as it was handed to the work
//   repositories/<repository>.git    the commits, and nothing else, of the branches that reviews of a repository compare
//   scratch/<any>                    a repository of the moment, gone when the change was read
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import type { CompanyFiles } from "../../workforce/application/company-files.port.js";
import type { HandoverFile, HandoverKind } from "../domain/handover.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MOMENT_MS = 2 * 3_600_000;

// A file as it is written down.
export interface KeptFile {
  name: string;
  kind: HandoverKind;
  sha256: string;
  size: number;
  about: string;
}

const digestOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

@Injectable()
export class ReviewFiles implements CompanyFiles {
  readonly companyFiles = "the changes its reviews were about";

  constructor(@Inject(APP_CONFIG) private readonly config: Pick<AppConfig, "data">) {}

  private of(orbitId: string): string {
    if (!UUID.test(orbitId)) throw new Error("a review's files are named by their account");
    return join(this.config.data.control, "pull-reviews", orbitId);
  }

  private at(orbitId: string, room: string, name: string): string {
    if (!UUID.test(name.replace(/\.git$/, ""))) throw new Error("a review's files are named by their account and an id");
    return join(this.of(orbitId), room, name);
  }

  repositoryOf(orbitId: string, repositoryId: string): string {
    return this.at(orbitId, "repositories", `${repositoryId}.git`);
  }

  // A folder of the moment, made; whoever asked for it removes it.
  async scratch(orbitId: string): Promise<{ path: string; gone: () => Promise<void> }> {
    const path = this.at(orbitId, "scratch", randomUUID());
    await mkdir(path, { recursive: true, mode: 0o700 });
    return { path, gone: () => rm(path, { recursive: true, force: true }) };
  }

  // All of a review's files at once: whole, or not there. Written again, they take the place of what was there.
  async write(orbitId: string, reviewId: string, files: readonly HandoverFile[]): Promise<KeptFile[]> {
    const to = this.at(orbitId, "reviews", reviewId);
    const { path, gone } = await this.scratch(orbitId);
    try {
      const kept: KeptFile[] = [];
      for (const f of files) {
        if (!NAME.test(f.name)) throw new Error("a review's file has a name no folder takes");
        await writeFile(join(path, f.name), f.bytes, { mode: 0o600, flag: "wx" });
        kept.push({ name: f.name, kind: f.kind, sha256: digestOf(f.bytes), size: f.bytes.length, about: f.about });
      }
      await mkdir(join(to, ".."), { recursive: true, mode: 0o700 });
      await rm(to, { recursive: true, force: true });
      await rename(path, to);
      return kept;
    } finally {
      await gone();
    }
  }

  async read(orbitId: string, reviewId: string, file: Pick<KeptFile, "name" | "sha256">): Promise<Buffer> {
    if (!NAME.test(file.name)) throw new Error("no such file");
    const bytes = await readFile(join(this.at(orbitId, "reviews", reviewId), file.name));
    if (digestOf(bytes) !== file.sha256) throw new Error(`${file.name} is not what was written down`);
    return bytes;
  }

  async remove(orbitId: string, reviewId: string): Promise<void> {
    await rm(this.at(orbitId, "reviews", reviewId), { recursive: true, force: true });
  }

  async removeRepository(orbitId: string, repositoryId: string): Promise<void> {
    await rm(this.repositoryOf(orbitId, repositoryId), { recursive: true, force: true });
  }

  // The repositories an account's reviews keep commits of.
  async repositories(orbitId: string): Promise<string[]> {
    const names = await readdir(join(this.of(orbitId), "repositories")).catch((): string[] => []);
    return names.filter((n) => UUID.test(n.replace(/\.git$/, ""))).map((n) => n.replace(/\.git$/, ""));
  }

  async removeCompanys(orbitId: string): Promise<void> {
    await rm(this.of(orbitId), { recursive: true, force: true });
  }

  // What a stopped process left of its moments: those that began longer ago than any lasts.
  async sweep(): Promise<void> {
    const root = join(this.config.data.control, "pull-reviews");
    for (const orbitId of await readdir(root).catch((): string[] => [])) {
      const room = join(root, orbitId, "scratch");
      for (const name of await readdir(room).catch((): string[] => [])) {
        const made = await stat(join(room, name)).catch(() => null);
        if (made !== null && Date.now() - made.mtimeMs > MOMENT_MS) await rm(join(room, name), { recursive: true, force: true });
      }
    }
  }
}
