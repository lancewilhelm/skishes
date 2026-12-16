import { describe, expect, test } from "bun:test";
import {
  SIDEBAR_COLLAPSE_AT,
  SIDEBAR_KEY_STEP,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  clampSidebarWidth,
  dragSidebar,
  stepSidebar,
} from "../src/sidebar-width.ts";

describe("dragSidebar", () => {
  test("follows the pointer between the narrowest and widest widths", () => {
    expect(dragSidebar(300.4, 264)).toEqual({ collapsed: false, width: 300 });
  });

  test("stops at the widest width", () => {
    expect(dragSidebar(900, 264)).toEqual({ collapsed: false, width: SIDEBAR_MAX_WIDTH });
  });

  test("holds the narrowest width until the pointer reaches the collapse point", () => {
    expect(dragSidebar(SIDEBAR_COLLAPSE_AT, 264)).toEqual({ collapsed: false, width: SIDEBAR_MIN_WIDTH });
  });

  test("collapses past the collapse point and keeps the width from the start of the drag", () => {
    expect(dragSidebar(SIDEBAR_COLLAPSE_AT - 1, 320)).toEqual({ collapsed: true, width: 320 });
  });

  test("expands a collapsed sidebar once the pointer passes the collapse point", () => {
    expect(dragSidebar(SIDEBAR_COLLAPSE_AT + 10, 320)).toEqual({ collapsed: false, width: SIDEBAR_MIN_WIDTH });
  });
});

describe("stepSidebar", () => {
  test("moves the edge by one step", () => {
    expect(stepSidebar({ collapsed: false, width: 264 }, 1)).toEqual({ collapsed: false, width: 264 + SIDEBAR_KEY_STEP });
    expect(stepSidebar({ collapsed: false, width: 264 }, -1)).toEqual({ collapsed: false, width: 264 - SIDEBAR_KEY_STEP });
  });

  test("collapses from the narrowest width and expands back to the saved width", () => {
    const collapsed = stepSidebar({ collapsed: false, width: SIDEBAR_MIN_WIDTH }, -1);
    expect(collapsed).toEqual({ collapsed: true, width: SIDEBAR_MIN_WIDTH });
    expect(stepSidebar(collapsed, -1)).toBe(collapsed);
    expect(stepSidebar({ collapsed: true, width: 300 }, 1)).toEqual({ collapsed: false, width: 300 });
  });
});

test("clampSidebarWidth keeps widths in range", () => {
  expect(clampSidebarWidth(10)).toBe(SIDEBAR_MIN_WIDTH);
  expect(clampSidebarWidth(10_000)).toBe(SIDEBAR_MAX_WIDTH);
});
