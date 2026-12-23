const LOOPS = new Set(["ForStatement", "ForInStatement", "ForOfStatement", "WhileStatement", "DoWhileStatement"])
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"])

const MESSAGE = "Move this `import()` before the loop. The module loads once, but each pass pays for the await."

function isInsideLoop(node) {
  for (let parent = node.parent; parent && !FUNCTIONS.has(parent.type); parent = parent.parent) {
    if (LOOPS.has(parent.type)) {
      return true
    }
  }

  return false
}

export const noImportInLoopRule = {
  meta: {
    type: "problem",
    docs: { description: "Disallow import() inside a loop body." },
    schema: [],
  },
  create(context) {
    return {
      ImportExpression(node) {
        if (isInsideLoop(node)) {
          context.report({ node, message: MESSAGE })
        }
      },
    }
  },
}
