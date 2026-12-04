import assert from "node:assert/strict";
import { test } from "node:test";
import { isLandscape, parseZellijPaneSize, zellijPaneId } from "../src/terminal.js";

test("pixel dimensions decide orientation directly", () => {
  assert.equal(isLandscape({ cols: 80, rows: 24, pixelWidth: 1600, pixelHeight: 900 }), true);
  assert.equal(isLandscape({ cols: 80, rows: 24, pixelWidth: 800, pixelHeight: 1200 }), false);
  // Exactly square counts as landscape (>=).
  assert.equal(isLandscape({ cols: 80, rows: 24, pixelWidth: 1000, pixelHeight: 1000 }), true);
});

test("without pixels, cells are approximated as twice as tall as wide", () => {
  // 200 cols vs 50 rows -> 200 >= 100 -> landscape.
  assert.equal(isLandscape({ cols: 200, rows: 50 }), true);
  // 80 cols vs 50 rows -> 80 < 100 -> portrait.
  assert.equal(isLandscape({ cols: 80, rows: 50 }), false);
  // Boundary: cols === rows*2 counts as landscape.
  assert.equal(isLandscape({ cols: 100, rows: 50 }), true);
});

test("zellij pane ids are normalised to terminal_<n>", () => {
  assert.equal(zellijPaneId("4"), "terminal_4");
  assert.equal(zellijPaneId(" terminal_5\n"), "terminal_5");
  assert.equal(zellijPaneId("plugin_2"), "plugin_2");
});

test("zellij list-panes output yields the terminal pane's content size", () => {
  const json = JSON.stringify([
    { id: 4, is_plugin: true, pane_content_columns: 10, pane_content_rows: 1 },
    { id: 4, is_plugin: false, pane_content_columns: 129, pane_content_rows: 60 },
    { id: 5, is_plugin: false, exited: true, pane_content_columns: 80, pane_content_rows: 24 },
  ]);
  assert.deepEqual(parseZellijPaneSize(json, "terminal_4"), { cols: 129, rows: 60 });
  assert.deepEqual(parseZellijPaneSize(json, "4"), { cols: 129, rows: 60 });
  // Exited or missing panes count as gone.
  assert.equal(parseZellijPaneSize(json, "terminal_5"), null);
  assert.equal(parseZellijPaneSize(json, "terminal_9"), null);
  assert.equal(parseZellijPaneSize(json, "plugin_4"), null);
});
