import { describe, expect, test } from "vitest";

import { EMPTY_TIPTAP_DOC } from "@/lib/tiptap-content";
import { v } from "@/lib/validation";
import {
  CMS_CONTENT_MAX_DEPTH,
  CMS_CONTENT_MAX_JSON_LENGTH,
  cmsContentDocSchema,
} from "@/schemas/cms-content.schema";

describe("cmsContentDocSchema", () => {
  test("accepts the documents the editor writes", () => {
    const editorDoc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Title" }] },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Bold", marks: [{ type: "bold" }] }],
        },
        { type: "image", attrs: { src: "/cms-images/a.png", alt: "A", title: "A" } },
      ],
    };

    expect(v.safeParse(cmsContentDocSchema, EMPTY_TIPTAP_DOC).success).toBe(true);
    expect(v.safeParse(cmsContentDocSchema, { type: "doc", content: [] }).success).toBe(true);
    expect(v.safeParse(cmsContentDocSchema, editorDoc).success).toBe(true);
  });

  test("refuses a value that is not a doc", () => {
    for (const value of ["hello", 42, null, [], {}, { type: "paragraph" }, { type: "doc", content: "x" }]) {
      expect(v.safeParse(cmsContentDocSchema, value).success).toBe(false);
    }
  });

  test("refuses a node without a type", () => {
    const doc = { type: "doc", content: [{ content: [] }] };

    expect(v.safeParse(cmsContentDocSchema, doc).success).toBe(false);
  });

  test("refuses a tree deeper than the limit", () => {
    let node: Record<string, unknown> = { type: "text", text: "deep" };

    for (let level = 0; level < CMS_CONTENT_MAX_DEPTH; level++) {
      node = { type: "blockquote", content: [node] };
    }

    expect(v.safeParse(cmsContentDocSchema, { type: "doc", content: [node] }).success).toBe(false);
  });

  test("refuses a document over the size limit", () => {
    const doc = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "x".repeat(CMS_CONTENT_MAX_JSON_LENGTH) }] }],
    };

    expect(v.safeParse(cmsContentDocSchema, doc).success).toBe(false);
  });
});
