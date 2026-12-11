import type { JSONContent } from "@tiptap/core";

import { encodeValidationMessage, maxString, v, validationKey } from "@/lib/validation";

// D1 stores the document as one TEXT value, so its serialized size must stay well under the row limit.
export const CMS_CONTENT_MAX_JSON_LENGTH = 500_000;
export const CMS_CONTENT_MAX_DEPTH = 64;
const CMS_CONTENT_MAX_CHILDREN = 10_000;
const CMS_CONTENT_NODE_TYPE_MAX_LENGTH = 64;

const INVALID_DOCUMENT_MESSAGE = validationKey("invalidObject");

const cmsContentNodeSchema: v.GenericSchema<JSONContent> = v.looseObject({
  type: maxString(CMS_CONTENT_NODE_TYPE_MAX_LENGTH),
  content: v.optional(
    v.pipe(
      v.array(v.lazy(() => cmsContentNodeSchema)),
      v.maxLength(CMS_CONTENT_MAX_CHILDREN)
    )
  ),
});

// A TipTap document. The size and depth check runs first, so the recursive schema never meets a hostile tree.
export const cmsContentDocSchema: v.GenericSchema<unknown, JSONContent> = v.config(v.pipe(
  v.unknown(),
  v.check(isWithinDocumentDepth, INVALID_DOCUMENT_MESSAGE),
  v.check(
    isWithinDocumentSize,
    encodeValidationMessage("maxLength", { max: CMS_CONTENT_MAX_JSON_LENGTH })
  ),
  v.looseObject(
    {
      type: v.literal("doc", INVALID_DOCUMENT_MESSAGE),
      content: v.optional(
        v.pipe(v.array(cmsContentNodeSchema), v.maxLength(CMS_CONTENT_MAX_CHILDREN))
      ),
    },
    INVALID_DOCUMENT_MESSAGE
  )
), { abortPipeEarly: true });

function isWithinDocumentDepth(input: unknown): boolean {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: input, depth: 0 }];

  for (let item = stack.pop(); item; item = stack.pop()) {
    const { value, depth } = item;

    if (depth > CMS_CONTENT_MAX_DEPTH) {
      return false;
    }

    if (typeof value === "object" && value !== null) {
      for (const child of Object.values(value)) {
        stack.push({ value: child, depth: depth + 1 });
      }
    }
  }

  return true;
}

function isWithinDocumentSize(input: unknown): boolean {
  return (JSON.stringify(input) ?? "").length <= CMS_CONTENT_MAX_JSON_LENGTH;
}
