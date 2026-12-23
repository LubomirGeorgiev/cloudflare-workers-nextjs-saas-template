const NAVIGATION_METHODS = new Set(["push", "replace", "prefetch"])

const MESSAGE =
  "This router comes from `next/navigation`, which adds no locale prefix. Import `useRouter` from `@/i18n/navigation`. Keep `next/navigation` only for `refresh()` and for targets outside `app/[locale]/`."

export const refreshOnlyNextRouterRule = {
  meta: {
    type: "problem",
    docs: { description: "Allow only refresh() and back() on the unlocalized next/navigation router." },
    schema: [],
  },
  create(context) {
    let hookName = null
    const routerNames = new Set()

    return {
      ImportDeclaration(node) {
        if (node.source.value !== "next/navigation") {
          return
        }

        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportSpecifier" && specifier.imported.name === "useRouter") {
            hookName = specifier.local.name
          }
        }
      },
      VariableDeclarator(node) {
        if (hookName !== null && node.init?.type === "CallExpression" && node.init.callee.name === hookName && node.id.type === "Identifier") {
          routerNames.add(node.id.name)
        }
      },
      CallExpression(node) {
        const callee = node.callee

        if (
          callee.type === "MemberExpression" &&
          callee.object.type === "Identifier" &&
          routerNames.has(callee.object.name) &&
          NAVIGATION_METHODS.has(callee.property.name)
        ) {
          context.report({ node, message: MESSAGE })
        }
      },
    }
  },
}
