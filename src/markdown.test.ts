import { describe, expect, it } from "vitest";
import {
  extractHeadings,
  extractLinks,
  newNotePath,
  parseLinkText,
  resolveLink,
  stripFrontmatter,
} from "./markdown";

describe("parseLinkText", () => {
  it("splits heading and alias", () => {
    expect(parseLinkText("folder/Note#Intro|see intro")).toEqual({
      target: "folder/Note",
      heading: "Intro",
      alias: "see intro",
      embed: false,
    });
  });
});

describe("extractLinks", () => {
  it("finds wikilinks, embeds and local markdown links, skipping code and urls", () => {
    const note = [
      "---",
      "related: \"[[Ignored]]\"",
      "---",
      "See [[Alpha]] and ![[pic.png]].",
      "A [doc](sub/Beta.md) and [web](https://x.y) and [anchor](#top).",
      "`[[NotInline]]`",
      "```",
      "[[NotFenced]]",
      "```",
      "End [[Gamma#H|g]]",
    ].join("\n");
    expect(extractLinks(note).map((l) => [l.target, l.embed])).toEqual([
      ["Alpha", false],
      ["pic.png", true],
      ["sub/Beta.md", false],
      ["Gamma", false],
    ]);
  });
});

describe("extractHeadings", () => {
  it("returns headings with file line numbers, outside code", () => {
    const note = "---\na: 1\n---\n# One\n```\n# not\n```\n## Two ##";
    expect(extractHeadings(note)).toEqual([
      { level: 1, text: "One", line: 3 },
      { level: 2, text: "Two", line: 7 },
    ]);
  });
});

describe("stripFrontmatter", () => {
  it("parses yaml and reports the body start", () => {
    const fm = stripFrontmatter("---\ntags: [a, b]\ntitle: X\n---\nbody");
    expect(fm.data).toEqual({ tags: ["a", "b"], title: "X" });
    expect(fm.body).toBe("body");
    expect(fm.bodyStartLine).toBe(4);
  });
  it("leaves notes without frontmatter alone", () => {
    expect(stripFrontmatter("# hi").data).toBeNull();
  });
});

describe("resolveLink", () => {
  const paths = [
    "README.md",
    "Work/Plan.md",
    "Personal/Plan.md",
    "Personal/Deep/Plan.md",
    "Work/assets/pic.png",
    "Work/Sub/Note.md",
  ];
  it("matches an exact path with or without .md, case-insensitively", () => {
    expect(resolveLink("work/plan", "README.md", paths)).toBe("Work/Plan.md");
    expect(resolveLink("README.md", "Work/Plan.md", paths)).toBe("README.md");
  });
  it("resolves relative to the linking note's folder", () => {
    expect(resolveLink("Sub/Note", "Work/Plan.md", paths)).toBe("Work/Sub/Note.md");
    expect(resolveLink("../README", "Work/Plan.md", paths)).toBe("README.md");
  });
  it("resolves ./ links next to the linking note, not at the vault root", () => {
    const withReadmes = [...paths, "Work/README.md"];
    expect(resolveLink("./README.md", "Work/Plan.md", withReadmes)).toBe("Work/README.md");
    expect(resolveLink("README.md", "Work/Plan.md", withReadmes)).toBe("README.md");
  });
  it("prefers the same-name note nearest the linking note", () => {
    expect(resolveLink("Plan", "Personal/Other.md", paths)).toBe("Personal/Plan.md");
    expect(resolveLink("Plan", "Work/Sub/Note.md", paths)).toBe("Work/Plan.md");
  });
  it("finds attachments by file name", () => {
    expect(resolveLink("pic.png", "README.md", paths)).toBe("Work/assets/pic.png");
  });
  it("returns null for a missing note", () => {
    expect(resolveLink("Nope", "README.md", paths)).toBeNull();
  });
});

describe("newNotePath", () => {
  it("follows the configured new-note location", () => {
    expect(newNotePath("Idea", { newFileLocation: "folder", newFileFolderPath: "Inbox" }, "A/B.md")).toBe("Inbox/Idea.md");
    expect(newNotePath("Idea", { newFileLocation: "current" }, "A/B.md")).toBe("A/Idea.md");
    expect(newNotePath("Idea", {}, "A/B.md")).toBe("Idea.md");
    expect(newNotePath("X/Idea.md", {}, null)).toBe("X/Idea.md");
  });
});
