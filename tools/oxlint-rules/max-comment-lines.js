const MAX_COMMENT_LINES = 3

const MESSAGE = `Cut this comment to ${MAX_COMMENT_LINES} lines or fewer. Keep the one reason that the reader cannot infer from the code.`

function countTextLines(comment) {
  return comment.value.split("\n").filter((line) => /[^\s*]/.test(line)).length
}

// Consecutive `//` lines are one comment for the reader, so they count together.
function groupComments(comments) {
  const groups = []

  for (const comment of comments) {
    const last = groups.at(-1)

    if (comment.type === "Line" && last?.type === "Line" && comment.loc.start.line === last.endLine + 1) {
      last.endLine = comment.loc.end.line
      last.lines += countTextLines(comment)
      continue
    }

    groups.push({ type: comment.type, node: comment, endLine: comment.loc.end.line, lines: countTextLines(comment) })
  }

  return groups
}

export const maxCommentLinesRule = {
  meta: {
    type: "suggestion",
    docs: { description: "Limit a comment to three lines of text." },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const group of groupComments(context.sourceCode.getAllComments())) {
          if (group.lines > MAX_COMMENT_LINES) {
            context.report({ node: group.node, message: MESSAGE })
          }
        }
      },
    }
  },
}
