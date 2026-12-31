import type { Listing } from "@shared/listings";

/** Shared panels with pictures, and the tiles Settings, Community draws for them. */

export function shot(color: string, height: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = height;
  const pen = canvas.getContext("2d") as CanvasRenderingContext2D;
  pen.fillStyle = color;
  pen.fillRect(0, 0, 640, height);
  return canvas.toDataURL("image/png").split(",")[1] as string;
}

export const panel = (id: string, name: string): Listing => ({
  id,
  kind: "panel",
  name,
  description: `What ${name} is for.`,
  author: "ana-r",
  repository: "https://github.com/ana-r/desk",
  repositoryId: 123_456_789,
  folder: id,
  license: "MIT",
  versions: [{ version: "1.0.0", commit: "a".repeat(40), listedOn: "2026-12-20" }],
});
export const recorded = (dark: string, light: string, height = 460) => [
  { theme: "dark" as const, sha256: dark.repeat(64), width: 640, height },
  { theme: "light" as const, sha256: light.repeat(64), width: 640, height },
];
export const tile = (id: string) =>
  document.querySelector(`[data-shared-item="${id}"]`) as HTMLElement;
export const picture = (root: Element) => root.querySelector("[data-panel-picture]") as HTMLElement;
