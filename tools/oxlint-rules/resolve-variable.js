/** The definition that an identifier refers to from where it stands, or `null` for a global. */
export function resolveDefinition({ sourceCode, identifier }) {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name)

    if (variable) {
      return variable.defs[0] ?? null
    }
  }

  return null
}

/** The value that `const name = <value>` gives the identifier, or `null` for any other definition. */
export function resolveInitializer({ sourceCode, identifier }) {
  const declarator = resolveDefinition({ sourceCode, identifier })?.node

  return declarator?.type === "VariableDeclarator" && declarator.id.type === "Identifier" ? declarator.init : null
}
