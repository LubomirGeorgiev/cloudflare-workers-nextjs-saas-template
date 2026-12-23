const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"])

const MESSAGE =
  'Call `getReadReplicaDB()` only inside a function with the "use cache: remote" directive: a replica can lag the last write. Use `getDB()` here.'

function hasRemoteCacheDirective(statements) {
  return statements.some((statement) => statement.directive === "use cache: remote")
}

// A callback inside a cached function runs as part of it, so each enclosing function counts.
function isInsideCachedFunction(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (FUNCTIONS.has(parent.type) && parent.body?.type === "BlockStatement" && hasRemoteCacheDirective(parent.body.body)) {
      return true
    }
  }

  return false
}

export const replicaReadNeedsCacheRule = {
  meta: {
    type: "problem",
    docs: { description: "Allow a D1 replica read only inside a remotely cached function." },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "getReadReplicaDB" && !isInsideCachedFunction(node)) {
          context.report({ node, message: MESSAGE })
        }
      },
    }
  },
}
