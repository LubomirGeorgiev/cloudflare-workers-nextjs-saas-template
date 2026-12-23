const SERVER_MODULES = new Set(["cloudflare:workers", "@/db"])

const MESSAGE =
  'Add `import "server-only"` at the top. This module reads a binding or the database, and the import makes a client bundle that reaches it fail the build.'

export const serverOnlyForBindingsRule = {
  meta: {
    type: "problem",
    docs: { description: 'Require `import "server-only"` in a module that imports a binding or the database.' },
    schema: [],
  },
  create(context) {
    return {
      Program(node) {
        const imports = node.body.filter((statement) => statement.type === "ImportDeclaration")
        const isGuarded =
          imports.some((statement) => statement.source.value === "server-only") ||
          node.body.some((statement) => statement.type === "ExpressionStatement" && statement.expression.value === "use server")
        const serverImport = imports.find(
          (statement) => statement.importKind !== "type" && SERVER_MODULES.has(statement.source.value),
        )

        if (serverImport && !isGuarded) {
          context.report({ node: serverImport, message: MESSAGE })
        }
      },
    }
  },
}
