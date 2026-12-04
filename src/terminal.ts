/**
 * Terminal multiplexer layer.
 *
 * Creates a split pane in the active multiplexer and runs a command there, and
 * reports pane geometry so a caller can orient the split along the bigger
 * dimension. WezTerm is preferred, then tmux, then zellij.
 *
 * Adapted from ~/pr-reviewer/src/terminal.ts.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";

export type Mux = "zellij" | "wezterm" | "tmux";

export interface SplitResult {
  /** Which multiplexer created the pane. */
  mux: Mux;
  /** Pane id, used to address the pane later (resize, close, drive editor). */
  paneId: string;
}

export interface PaneSize {
  cols: number;
  rows: number;
  /** True pixel dimensions, when the multiplexer reports them. */
  pixelWidth?: number;
  pixelHeight?: number;
}

function weztermBin(): string {
  const app = "/Applications/WezTerm.app/Contents/MacOS/wezterm";
  return fs.existsSync(app) ? app : "wezterm";
}

/** Normalise a zellij pane id ("4", "terminal_4") to the "terminal_<n>" form. */
export function zellijPaneId(id: string): string {
  const trimmed = id.trim();
  return /^\d+$/.test(trimmed) ? `terminal_${trimmed}` : trimmed;
}

/**
 * Find a terminal pane's size in `zellij action list-panes --json` output.
 * Plugin panes share the numeric id space with terminals, so they are skipped.
 */
export function parseZellijPaneSize(json: string, paneId: string): PaneSize | null {
  const m = /^terminal_(\d+)$/.exec(zellijPaneId(paneId));
  if (!m) return null;
  const id = Number(m[1]);
  const panes = JSON.parse(json) as Array<{
    id: number;
    is_plugin?: boolean;
    exited?: boolean;
    pane_content_columns?: number;
    pane_content_rows?: number;
    pane_columns?: number;
    pane_rows?: number;
  }>;
  const p = panes.find((x) => x.id === id && !x.is_plugin);
  if (!p || p.exited) return null;
  const cols = p.pane_content_columns ?? p.pane_columns;
  const rows = p.pane_content_rows ?? p.pane_rows;
  if (Number.isFinite(cols) && Number.isFinite(rows)) {
    return { cols: cols as number, rows: rows as number };
  }
  return null;
}

/** The multiplexer the pi TUI is currently running inside, or null. */
export function detectMux(): { mux: Mux; paneId: string } | null {
  // Prefer WezTerm (richer split API) when we are inside it.
  if (process.env.WEZTERM_PANE) {
    return { mux: "wezterm", paneId: process.env.WEZTERM_PANE };
  }
  if (process.env.TMUX) {
    try {
      const id = execFileSync("tmux", ["display-message", "-p", "#{pane_id}"], {
        encoding: "utf8",
      }).trim();
      if (id) return { mux: "tmux", paneId: id };
    } catch {
      /* fall through */
    }
  }
  if (process.env.ZELLIJ !== undefined && process.env.ZELLIJ_PANE_ID) {
    return { mux: "zellij", paneId: zellijPaneId(process.env.ZELLIJ_PANE_ID) };
  }
  return null;
}

/**
 * Open a split pane next to `fromPaneId` and run `command` there.
 *
 * `sideBySide` true splits the width (panes left/right); false stacks them
 * (panes top/bottom). `fraction` is the share of space the NEW pane takes.
 */
export function openSplit(opts: {
  mux: Mux;
  fromPaneId: string;
  dir: string;
  command: string;
  sideBySide: boolean;
  fraction?: number;
}): SplitResult {
  const { mux, fromPaneId, dir, command, sideBySide } = opts;
  const percent = Math.round((opts.fraction ?? 0.5) * 100);

  if (mux === "zellij") {
    // Zellij has no size option for tiled panes, so `fraction` is ignored and
    // the new pane takes half of the split. `--no-focus` keeps focus on pi.
    const out = execFileSync(
      "zellij",
      [
        "action",
        "new-pane",
        "--direction",
        sideBySide ? "right" : "down",
        "--near-current-pane",
        "--no-focus",
        "--close-on-exit",
        "--cwd",
        dir,
        "--",
        "/bin/sh",
        "-c",
        command,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, ZELLIJ_PANE_ID: fromPaneId.replace(/^terminal_/, "") },
      },
    );
    return { mux, paneId: zellijPaneId(out) };
  }

  if (mux === "wezterm") {
    const out = execFileSync(
      weztermBin(),
      [
        "cli",
        "split-pane",
        sideBySide ? "--right" : "--bottom",
        "--pane-id",
        fromPaneId,
        "--percent",
        String(percent),
        "--cwd",
        dir,
        "--",
        "/bin/sh",
        "-c",
        command,
      ],
      { encoding: "utf8" },
    );
    return { mux, paneId: out.trim() };
  }

  // tmux: -h = side-by-side, -v = stacked.
  const out = execFileSync(
    "tmux",
    [
      "split-window",
      sideBySide ? "-h" : "-v",
      "-t",
      fromPaneId,
      "-p",
      String(percent),
      "-P",
      "-F",
      "#{pane_id}",
      "-c",
      dir,
      command,
    ],
    { encoding: "utf8" },
  );
  return { mux, paneId: out.trim() };
}

/** Pane size in character cells (plus pixels for WezTerm), or null. */
export function paneSize(mux: Mux, paneId: string): PaneSize | null {
  try {
    if (mux === "zellij") {
      const out = execFileSync("zellij", ["action", "list-panes", "--json", "--geometry"], {
        encoding: "utf8",
      });
      return parseZellijPaneSize(out, paneId);
    }
    if (mux === "tmux") {
      const out = execFileSync(
        "tmux",
        ["display-message", "-p", "-t", paneId, "#{pane_width} #{pane_height}"],
        { encoding: "utf8" },
      );
      const [c, r] = out.trim().split(/\s+/).map(Number);
      if (Number.isFinite(c) && Number.isFinite(r)) return { cols: c, rows: r };
      return null;
    }
    const out = execFileSync(weztermBin(), ["cli", "list", "--format", "json"], {
      encoding: "utf8",
    });
    const panes = JSON.parse(out) as Array<{
      pane_id: number;
      size?: { cols: number; rows: number; pixel_width?: number; pixel_height?: number };
    }>;
    const p = panes.find((x) => x.pane_id === Number(paneId));
    if (p?.size && Number.isFinite(p.size.cols) && Number.isFinite(p.size.rows)) {
      return {
        cols: p.size.cols,
        rows: p.size.rows,
        pixelWidth: Number.isFinite(p.size.pixel_width) ? p.size.pixel_width : undefined,
        pixelHeight: Number.isFinite(p.size.pixel_height) ? p.size.pixel_height : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** True if the pane's physical width is larger than its physical height. */
export function isLandscape(size: PaneSize): boolean {
  if (size.pixelWidth && size.pixelHeight) {
    return size.pixelWidth >= size.pixelHeight;
  }
  // A text cell is roughly twice as tall as it is wide, so approximate the
  // physical aspect ratio from cells.
  return size.cols >= size.rows * 2;
}

/** Give a pane keyboard focus (best-effort). */
export function focusPane(mux: Mux, paneId: string): void {
  try {
    if (mux === "zellij") {
      execFileSync("zellij", ["action", "focus-pane-id", zellijPaneId(paneId)], {
        stdio: "ignore",
      });
    } else if (mux === "wezterm") {
      execFileSync(weztermBin(), ["cli", "activate-pane", "--pane-id", paneId], {
        stdio: "ignore",
      });
    } else {
      execFileSync("tmux", ["select-pane", "-t", paneId], { stdio: "ignore" });
    }
  } catch {
    /* best-effort */
  }
}

/** True if the pane still exists. */
export function paneAlive(mux: Mux, paneId: string): boolean {
  return paneSize(mux, paneId) !== null;
}

/** Close a pane by id (best-effort, never throws). */
export function closePane(mux: Mux, paneId: string): void {
  try {
    if (mux === "zellij") {
      execFileSync("zellij", ["action", "close-pane", "--pane-id", zellijPaneId(paneId)], {
        stdio: "ignore",
      });
    } else if (mux === "wezterm") {
      execFileSync(weztermBin(), ["cli", "kill-pane", "--pane-id", paneId], { stdio: "ignore" });
    } else {
      execFileSync("tmux", ["kill-pane", "-t", paneId], { stdio: "ignore" });
    }
  } catch {
    /* already gone */
  }
}
