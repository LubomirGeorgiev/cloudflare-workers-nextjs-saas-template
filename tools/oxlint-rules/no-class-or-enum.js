const CLASS_MESSAGE = "Use functions and plain objects, not a class. Only a class that extends an `Error` is allowed."
const ENUM_MESSAGE = "Use a const object with `as const`, not an enum. The values stay plain strings in JSON, D1, and forms."

export const noClassOrEnumRule = {
  meta: {
    type: "suggestion",
    docs: { description: "Disallow enums, and classes that do not extend an Error." },
    schema: [],
  },
  create(context) {
    function checkClass(node) {
      if (!(node.superClass?.type === "Identifier" && node.superClass.name.endsWith("Error"))) {
        context.report({ node, message: CLASS_MESSAGE })
      }
    }

    return {
      ClassDeclaration: checkClass,
      ClassExpression: checkClass,
      TSEnumDeclaration(node) {
        context.report({ node, message: ENUM_MESSAGE })
      },
    }
  },
}
