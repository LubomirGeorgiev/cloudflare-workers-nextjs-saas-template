const MESSAGE =
  "D1 has no transactions, so `transaction()` fails at runtime. Send the writes in one `db.batch([...])`: D1 rolls back the whole batch when one statement fails."

export const noD1TransactionRule = {
  meta: {
    type: "problem",
    docs: { description: "Disallow Drizzle transactions on D1." },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee
        const receiver = callee?.type === "MemberExpression" ? callee.object : null
        const receiverName = receiver?.type === "CallExpression" ? receiver.callee.name : receiver?.name

        if (callee?.property?.name === "transaction" && /db$/i.test(receiverName ?? "")) {
          context.report({ node, message: MESSAGE })
        }
      },
    }
  },
}
