const MESSAGE = "Put the body of this block on its own line. `curly --fix` leaves `if (x) {return null;}` on one line."

export const braceBodyOnOwnLineRule = {
  meta: {
    type: "layout",
    docs: { description: "Require the body of a control-flow block on its own line." },
    schema: [],
  },
  create(context) {
    function check(block) {
      if (block?.type === "BlockStatement" && block.body.length > 0 && block.loc.start.line === block.body[0].loc.start.line) {
        context.report({ node: block, message: MESSAGE })
      }
    }

    function checkBody(node) {
      check(node.body)
    }

    return {
      IfStatement(node) {
        check(node.consequent)
        check(node.alternate)
      },
      ForStatement: checkBody,
      ForInStatement: checkBody,
      ForOfStatement: checkBody,
      WhileStatement: checkBody,
      DoWhileStatement: checkBody,
    }
  },
}
