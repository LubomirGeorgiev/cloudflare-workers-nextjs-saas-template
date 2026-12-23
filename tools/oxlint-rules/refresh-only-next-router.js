import { resolveDefinition, resolveInitializer } from "./resolve-variable.js"

const NAVIGATION_METHODS = new Set(["push", "replace", "prefetch"])

const MESSAGE =
  "This router comes from `next/navigation`, which adds no locale prefix. Import `useRouter` from `@/i18n/navigation`. Keep `next/navigation` only for `refresh()` and for targets outside `app/[locale]/`."

function isNextUseRouter({ sourceCode, identifier }) {
  const definition = resolveDefinition({ sourceCode, identifier })

  return (
    definition?.type === "ImportBinding" &&
    definition.parent?.source.value === "next/navigation" &&
    definition.node.imported?.name === "useRouter"
  )
}

export const refreshOnlyNextRouterRule = {
  meta: {
    type: "problem",
    docs: { description: "Allow only refresh() and back() on the unlocalized next/navigation router." },
    schema: [],
  },
  create(context) {
    const { sourceCode } = context

    return {
      CallExpression(node) {
        const callee = node.callee

        if (
          callee.type !== "MemberExpression" ||
          callee.object.type !== "Identifier" ||
          !NAVIGATION_METHODS.has(callee.property.name)
        ) {
          return
        }

        const router = resolveInitializer({ sourceCode, identifier: callee.object })

        if (
          router?.type === "CallExpression" &&
          router.callee.type === "Identifier" &&
          isNextUseRouter({ sourceCode, identifier: router.callee })
        ) {
          context.report({ node, message: MESSAGE })
        }
      },
    }
  },
}
