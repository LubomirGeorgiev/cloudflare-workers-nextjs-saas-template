import { resolveInitializer } from "./resolve-variable.js"

const TTL_KEYS = new Set(["expirationTtl", "expiration"])

const MESSAGE =
  "Pass `{ expirationTtl }` to this KV put. KV never evicts, so a key without a TTL lives forever. For a fixed set of names, disable this rule on the line and name the set."

function getPropertyName(node) {
  return node?.type === "Identifier" ? node.name : node?.type === "Literal" ? String(node.value) : null
}

// Matches `kv.put`, `env.KV_STORE.put`, and `workerEnv.OAUTH_KV.put`. R2 and the Cache API also have a `put`.
function hasKvName(node) {
  const name = node?.type === "MemberExpression" ? getPropertyName(node.property) : getPropertyName(node)

  return name !== null && /^kv$|KV$|^KV_|_KV_|Kv$/.test(name)
}

function isKvReceiver({ sourceCode, node }) {
  return hasKvName(node) || (node.type === "Identifier" && hasKvName(resolveInitializer({ sourceCode, identifier: node })))
}

function mayHoldTtl(options) {
  if (!options) {
    return false
  }

  // A variable or a call can hold the TTL. Only a literal object proves that it is missing.
  return (
    options.type !== "ObjectExpression" ||
    options.properties.some((property) => property.type === "SpreadElement" || TTL_KEYS.has(getPropertyName(property.key)))
  )
}

export const kvPutRequiresTtlRule = {
  meta: {
    type: "problem",
    docs: { description: "Require a TTL on every KV put." },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee

        if (
          callee?.type === "MemberExpression" &&
          getPropertyName(callee.property) === "put" &&
          isKvReceiver({ sourceCode: context.sourceCode, node: callee.object }) &&
          !mayHoldTtl(node.arguments[2])
        ) {
          context.report({ node, message: MESSAGE })
        }
      },
    }
  },
}
