import { braceBodyOnOwnLineRule } from "./brace-body-on-own-line.js"
import { clientTranslationsUnderClientNamespaceRule } from "./client-translations-under-client-namespace.js"
import { kvPutRequiresTtlRule } from "./kv-put-requires-ttl.js"
import { maxCommentLinesRule } from "./max-comment-lines.js"
import { namedObjectParamsRule } from "./named-object-params.js"
import { noClassOrEnumRule } from "./no-class-or-enum.js"
import { noD1TransactionRule } from "./no-d1-transaction.js"
import { noImportInLoopRule } from "./no-import-in-loop.js"
import { noNextLinkInTranslatablePagesRule } from "./no-next-link-in-translatable-pages.js"
import { noObjectParamsInReactCacheRule } from "./no-object-params-in-react-cache.js"
import { noUnusedModuleExportsRule } from "./no-unused-module-exports.js"
import { refreshOnlyNextRouterRule } from "./refresh-only-next-router.js"
import { replicaReadNeedsCacheRule } from "./replica-read-needs-cache.js"
import { requireFormMethodPostRule } from "./require-form-method-post.js"
import { serverOnlyForBindingsRule } from "./server-only-for-bindings.js"

const plugin = {
  meta: {
    name: "project",
  },
  rules: {
    "brace-body-on-own-line": braceBodyOnOwnLineRule,
    "client-translations-under-client-namespace": clientTranslationsUnderClientNamespaceRule,
    "kv-put-requires-ttl": kvPutRequiresTtlRule,
    "max-comment-lines": maxCommentLinesRule,
    "named-object-params": namedObjectParamsRule,
    "no-class-or-enum": noClassOrEnumRule,
    "no-d1-transaction": noD1TransactionRule,
    "no-import-in-loop": noImportInLoopRule,
    "no-next-link-in-translatable-pages": noNextLinkInTranslatablePagesRule,
    "no-object-params-in-react-cache": noObjectParamsInReactCacheRule,
    "no-unused-module-exports": noUnusedModuleExportsRule,
    "refresh-only-next-router": refreshOnlyNextRouterRule,
    "replica-read-needs-cache": replicaReadNeedsCacheRule,
    "require-form-method-post": requireFormMethodPostRule,
    "server-only-for-bindings": serverOnlyForBindingsRule,
  },
}

export default plugin
