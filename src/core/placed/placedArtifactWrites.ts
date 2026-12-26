import { createHash } from "node:crypto";
import { speaksInfinitaryNames } from "@shared/contractFeatures";
import type { WorkOrderChannel, WorkOrderResponse } from "@shared/work";
import { PLACED_COPY_CHUNK_BYTES } from "@shared/work";
import { ARTIFACTS_FOLDER, artifactPath, OLDER_ARTIFACTS_FOLDER } from "../workspace/artifacts";
import type { PlacedCopiesOptions } from "./placedCopies";
import { sendSourceFile } from "./sourceFiles";

/**
 * The home's writes of evidence files and downloaded artifacts into a task's
 * working copy on another computer, as it writes them into its own.
 */
export class PlacedArtifactWrites {
  constructor(
    private readonly options: PlacedCopiesOptions,
    private readonly ask: <C extends WorkOrderChannel>(
      deviceId: string,
      channel: C,
      args: unknown,
    ) => Promise<WorkOrderResponse<C>>,
  ) {}

  writesEvidenceFiles(deviceId: string): boolean {
    return this.options.devices.takesCurrentWork(deviceId);
  }

  async writeEvidenceFile(
    taskId: string,
    deviceId: string,
    name: string,
    file: string,
  ): Promise<string> {
    if (!this.writesEvidenceFiles(deviceId))
      throw new Error("That computer needs an update to receive evidence files.");
    return sendSourceFile(this.options.devices, deviceId, taskId, name, file, undefined, true);
  }

  /** Whether that computer writes a selection of an artifact's files beside the whole one. */
  writesArtifactParts(deviceId: string): boolean {
    return this.options.devices.takesCurrentWork(deviceId);
  }

  /**
   * Writes an artifact this Mac downloaded, or a selection of its files
   * (`part`, only to a computer that `writesArtifactParts`), into the
   * task's working copy there, in pieces, as this Mac writes one into its
   * own; a file already there throws `EEXIST`, never written over. Answers
   * where it is there, in the folder that computer's version writes it in.
   */
  async writeArtifact(
    taskId: string,
    deviceId: string,
    artifact: { runId: number; artifactId: number; bytes: Uint8Array; part?: string },
  ): Promise<string> {
    if (artifact.part !== undefined && !this.writesArtifactParts(deviceId))
      throw new Error("That computer cannot write a selection of an artifact's files yet.");
    const folder = speaksInfinitaryNames(this.options.devices.version(deviceId)?.contract ?? "")
      ? ARTIFACTS_FOLDER
      : OLDER_ARTIFACTS_FOLDER;
    const path = artifactPath(artifact.runId, artifact.artifactId, folder, artifact.part);
    const bytes = Buffer.from(artifact.bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    let offset = 0;
    do {
      const piece = bytes.subarray(offset, offset + PLACED_COPY_CHUNK_BYTES);
      const { outcome } = await this.ask(deviceId, "inf:working-copy:artifact", [
        {
          task: taskId,
          runId: artifact.runId,
          artifactId: artifact.artifactId,
          ...(artifact.part !== undefined ? { part: artifact.part } : {}),
          size: bytes.length,
          sha256,
          offset,
          data: piece.toString("base64"),
        },
      ]);
      offset += piece.length;
      if (outcome === "exists")
        throw Object.assign(new Error("The artifact is already in the working copy."), {
          code: "EEXIST",
        });
      if (outcome === "written") return path;
    } while (offset < bytes.length);
    throw new Error("The artifact did not arrive whole.");
  }
}
