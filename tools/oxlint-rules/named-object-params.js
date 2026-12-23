const MESSAGE =
  "Take one named object instead of positional parameters, so a call site names each value and cannot swap two of them."

// `"use cache"` builds its key from the arguments, so those functions take primitives on purpose.
function isCacheKeyed(node) {
  return node.body?.body.some((statement) => /^use cache/.test(statement.expression?.value ?? "")) ?? false
}

// Only declarations: a callback or an object method can have a signature that a library sets.
export const namedObjectParamsRule = {
  meta: {
    type: "suggestion",
    docs: { description: "Require one named object for a declared function with more than one parameter." },
    schema: [],
  },
  create(context) {
    return {
      FunctionDeclaration(node) {
        if (!isCacheKeyed(node) && node.params.filter((param) => param.name !== "this").length > 1) {
          context.report({ node: node.id ?? node, message: MESSAGE })
        }
      },
    }
  },
}
