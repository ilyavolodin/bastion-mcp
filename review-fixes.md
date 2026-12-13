# Combined review findings (code-review.agy.md + code-review.gpt.md)

Status: `todo` | `fixed` (test failed first, now passes) | `not-reproduced` | `no-behavioral-test` (refactor, covered by existing suite) 
Sources: CRIT/HIGH/MED/LOW/INFO = agy; H/M/L = gpt. Merged duplicates share one row.

| ID | Summary | Area | Test | Status |
|---|---|---|---|---|
| CRIT-01 | Cedar checks prefixed names/URIs instead of upstream ids | mcp-downstream | mcp-downstream/test/review-regressions.test.ts | fixed |
| CRIT-02 | filterVisible memo ignores `resource in <leaf>` | policy/cedar.ts | policy/test/review-regressions.test.ts | fixed |
| CRIT-03 | ipInCidr `"x/"` = /0, throws on bad CIDR; config unvalidated | core/net.ts | core/test/review-regressions.test.ts | fixed |
| CRIT-04 | IPv4-mapped / non-canonical IPv6 evade SSRF denial | core/net.ts | core/test/review-regressions.test.ts | fixed |
| CRIT-05 | admin gate bypass via pluginJson.mcpServers, case-sensitive classify | plugins | plugins/test/review-regressions.test.ts | fixed |
| HIGH-01 | PATCH catalog entry publishes org-wide without publish.org | api | api/test/review-regressions.test.ts | fixed |
| HIGH-02 | team install skips catalog entry visibility | api | api/test/review-regressions.test.ts | fixed |
| HIGH-03 | marketplace item / auto-install skip entry visibility | api | api/test/review-regressions.test.ts | fixed |
| HIGH-04 | runner install path/flag/directive injection | runner, sandbox | runner/test/review-regressions.test.ts | fixed |
| HIGH-05 | parseRequirements skips pip directives | sandbox | sandbox/test/review-regressions.test.ts | fixed |
| HIGH-06 | MAX_TAGS / truncation bypass forbid arg rules | policy | policy/test/review-regressions.test.ts | fixed |
| HIGH-07 | urlGuard misses IPv6 and scheme-only URIs | guards | guards/test/review-regressions.test.ts | fixed |
| HIGH-08 | depth>64 strings unscanned | guards | guards/test/review-regressions.test.ts | fixed |
| HIGH-09 | mergeProfiles clamps latency budget to 1500 | guards | guards/test/review-regressions.test.ts | fixed |
| HIGH-10 | defineRoute drops bodyLimit | api | api/test/review-regressions.test.ts | fixed |
| HIGH-11 | CSRF on server forms and JSON /auth/local | server | server/test/auth-login + auth-connect-scim (integration) | fixed |
| HIGH-12 | OIDC discovery endpoints unvalidated | credential | credential/test/review-regressions.test.ts | fixed |
| HIGH-13 | git credential helper newline injection | credential | credential/test/review-regressions.test.ts | fixed |
| HIGH-14 | remote fetch follows redirects | mcp-upstream | mcp-upstream/test/review-redirect.test.ts | fixed |
| HIGH-15 | zip bomb / central directory bounds | plugins |  | not-reproduced (fflate caps output at the declared size; no memory blow-up) |
| HIGH-16 | matchUriTemplate ReDoS and operator bugs | overrides | overrides/test/review-regressions.test.ts | fixed |
| HIGH-17 | ID-JAG refetch amplification, issuer unchecked | auth | auth/test/review-regressions.test.ts | fixed |
| HIGH-18 | break-glass password length unbounded | auth | auth/test/review-regressions.test.ts | fixed |
| HIGH-19 | resolveTemplate prototype lookup | core | core/test/review-regressions.test.ts | fixed |
| HIGH-20 | OTel tool args/results unredacted, unbounded | telemetry | telemetry/test/review-regressions.test.ts | fixed |
| HIGH-21 | backup header unvalidated | server | server/test/review-backup.test.ts | fixed |
| HIGH-22 | bad uuid/cursor -> 500 in observability/audit | server, api | server/test/review-observability.test.ts | fixed |
| HIGH-23 | internal RPC unbounded body, drain hang, swallowed errors | mcp-upstream | mcp-upstream/test/review-rpc.test.ts | fixed |
| HIGH-24 | git http-backend enqueue after cancel, header cap, truncation | plugins | plugins/test/review-regressions.test.ts | fixed |
| HIGH-25 | runner pendingExit undeliverable | runner | runner/test/review-regressions.test.ts | fixed (an existing test asserted the opposite; updated it and TDD 8.3) |
| HIGH-26 | cross-worker continuation binding mismatch | mcp-upstream | mcp-upstream/test/service-remote.integration.test.ts | fixed |
| HIGH-27 | params.task dropped, extension check dead | mcp-downstream/upstream | mcp-{downstream,upstream}/test/review-regressions.test.ts | fixed |
| HIGH-28 | ListenManager refcount leaks, no reopen | mcp-upstream | mcp-upstream/test/listen-backoff.test.ts | fixed |
| HIGH-29 + M1 | late primary admission leaks lease/charge, unhandled rejection | limits | limits/test/review-regressions.test.ts | fixed (leases and charges; the unhandled rejection did not reproduce: Promise.race handles it) |
| HIGH-30 | mergeLayers drops `added` | overrides | overrides/test/review-regressions.test.ts | fixed |
| HIGH-31a | addSigningKey race deletes live key | db | db/test/repositories/review-regressions.integration.test.ts | fixed |
| HIGH-31b | org_settings.set ignores If-Match | db | db/test/repositories/review-regressions.integration.test.ts | fixed |
| HIGH-31c + H1 | vault put version race; rewrap overwrites newer key | secrets, db | secrets/test/review-regressions.test.ts | fixed |
| HIGH-31d | catalog version publish vs update/delete race | db | db/test/repositories/review-regressions.integration.test.ts | fixed |
| HIGH-31e | CallLogWriter backoff bypass, close race | telemetry | telemetry/test/review-regressions.test.ts | fixed (backoff; the close() half did not reproduce: every row is written or counted as dropped) |
| HIGH-31f | partial startup leaks | server | server/test/review-startup.test.ts | fixed |
| HIGH-31g + H3 | scheduler leadership retained after failure/loss | server | server/test/review-leader.test.ts | fixed |
| HIGH-31h | SCIM snapshots IdP connection at boot | server | server/test/auth-connect-scim.integration.test.ts | fixed |
| HIGH-31i | TestPanel stale versionId | web | web/src/test/review-observability.test.tsx | fixed |
| HIGH-31j + M10 | series ranges coerced to 24h; silent pagination truncation | web | web/src/test/review-observability.test.tsx | fixed for series (generic list paging still capped silently) |
| HIGH-31k | Monaco markers/theme not updated | web | web/src/test/review-editor-logs.test.tsx | fixed |
| HIGH-31l | plugin editor readOnly/publish/load error | web | web/src/test/review-plugin-editor.test.tsx | fixed |
| HIGH-31m | logs tab autoscroll | web | web/src/test/review-editor-logs.test.tsx | fixed |
| HIGH-31n | settings PATCH unhandled rejection | web | web/src/test/review-web.test.tsx | fixed |
| HIGH-31o | rolePreview enabled in prod | web | web/src/test/review-web.test.tsx | fixed |
| H2 + MED-34 | split deployment skips sandbox GC; returnTo/signal/scheduler ignored | server | server/test/review-startup + review-installation-ports + auth returnTo | fixed |
| H4 | catalog publish does not advance following marketplaces | api, plugins | api/test/review-regressions + server/test/review-reconcile | fixed |
| H5 | releases rebuilt from mutable inputs | plugins, db | plugins and db review-regressions tests | fixed (releases recorded earlier still replay from current values) |
| H6 + MED-38c | release equality depends on key order | plugins | plugins/test/review-regressions.test.ts | fixed |
| H7 | pinned manifest archive URLs lack release | plugins | plugins/test/review-regressions.test.ts | fixed |
| H8 | git cache reuse across marketplaces | plugins | plugins/test/review-regressions.test.ts | fixed |
| H9 | plugin sync skips incomplete import | server | server/test/plugins-registry.integration.test.ts | fixed |
| MED-01 | authorizeRoute fails open on unknown rule | api | api/test/review-regressions.test.ts | fixed |
| MED-02 | registry request flows skip enabled/namespace | api | api/test/review-regressions.test.ts | fixed |
| MED-03 | maintenance gate misses routes | server | server/test/review-edge.test.ts | fixed (also blocks SSO callback during maintenance; local sign-in stays open) |
| MED-04 | DNS rebinding in git import | server | server/test/review-edge + api/test/review-regressions | fixed (clone pinned per request; import URL must be https) |
| MED-05 | unconditional trustProxy | server | server/test/review-edge.test.ts | fixed (new BASTION_TRUSTED_PROXIES, default private ranges) |
| MED-06 | overrides preview missing service team | api | api/test/review-regressions.test.ts | fixed |
| MED-07 | audit redact only top-level | api | api/test/review-regressions.test.ts | fixed |
| MED-08 | reply.hijack drops security headers | api, server | api/test/review-regressions.test.ts | fixed |
| MED-09 | invalid ipCidrs fail open | policy | policy/test/review-regressions.test.ts | fixed |
| MED-10 | applyMeta allows overwriting protected keys | overrides | overrides/test/review-regressions.test.ts | fixed |
| MED-11 | added item count limit not enforced | overrides | overrides/test/review-regressions.test.ts | fixed |
| MED-12 | regex match cap evades redaction | guards | guards/test/review-regressions.test.ts | fixed (escalates to block) |
| MED-13 | sameOriginPrefix segment boundary | auth | auth/test/oauth/upstream-broker.test.ts | fixed |
| MED-14 | DEK zeroization | secrets | secrets/test/review-regressions.test.ts | fixed |
| MED-15 | unvalidated external URLs / popup block | web | web/src/test/review-web.test.tsx | fixed |
| MED-16 | idempotency race, incomplete replay | api | api/test/review-regressions.test.ts | fixed (concurrent duplicate gets 409; raw and 204 replies now replay) |
| MED-17 | If-Match TOCTOU | api, server | api/test/review-regressions.test.ts | fixed (check inside a serializable transaction; no real-Postgres race test) |
| MED-18 | If-Match bypass via unnormalized path | api | api/test/review-regressions.test.ts | fixed |
| MED-19 | read outside tx in updateMe/putMirror | api | api/test/review-regressions.test.ts | fixed |
| MED-20 | side effects inside tx; publishAfterCommit retried | api, server | api/test/review-regressions.test.ts | fixed secrets.delete (revokeAll stays before commit: fail-closed; publishAfterCommit never throws, so retry claim does not apply) |
| MED-21 | non-atomic INCR+EXPIRE | auth, server | server/test/login-throttle + auth/test/review-regressions | fixed |
| MED-22 | recordRisk read-modify-write | guards | guards/test/review-regressions + server/test/review-risk | fixed |
| MED-23 | PAT born revoked | auth | auth/test/identity/pat.test.ts | fixed |
| MED-24 | bwrap child leak / concurrent create | sandbox | sandbox/test/review-regressions.test.ts | fixed |
| MED-25 | /v1/stop ignores install; new URL crash | runner | runner/test/review-regressions.test.ts | fixed |
| MED-26 | InstanceManager lifecycle bugs | mcp-upstream | mcp-upstream/test/review-regressions.test.ts | fixed |
| MED-27 | RemotePool shared signal / leak after closeAll | mcp-upstream | mcp-upstream/test/review-regressions.test.ts | fixed |
| MED-28 | egress proxy 502 truncation, span leak, timeout | sandbox | sandbox/test/review-regressions.test.ts | fixed |
| MED-29 | stdio transport leaks websocket | sandbox | sandbox/test/review-regressions.test.ts | fixed |
| MED-30 | OAuth broker never closes dispatcher pool | auth | auth/test/review-regressions.test.ts | fixed |
| MED-31 | global SlotCache leak/capacity | policy | policy/test/review-regressions.test.ts | fixed |
| MED-32 | client disconnect detection | api | api/test/review-regressions.test.ts | fixed |
| MED-33 | api-client non-JSON and header case | api-client | api-client/test/client.test.ts | fixed |
| MED-35 | KubeApi ignores AbortSignal, listener leak | sandbox | sandbox/test/review-regressions.test.ts | fixed |
| MED-36 | pre-aborted signal hangs, unconsumed bodies | sandbox, registry, mcp-downstream | sandbox, registry, mcp-downstream review-regressions | fixed |
| MED-37 | ws maxPayload, truncateUtf8 O(n^2), stderr rejection | sandbox, runner | sandbox/test/review-regressions.test.ts | fixed (ws maxPayload added on both ends, no test for it) |
| MED-38a | negative cache not cleared after auto-create | mcp-downstream | mcp-downstream/test/review-regressions (release canonicalJson fixed earlier) | fixed |
| MED-38b | resource URI resolution precedence | router | router/test/review-regressions.test.ts | fixed |
| MED-39 | assorted contract bugs (13 items) | plugins, registry, mcp-*, router | review-contracts.test.ts (plugins, registry, router, mcp-upstream); MED-39 cases in mcp-upstream integration tests, plugins channels.test.ts, ops-tools-call, ops-other | fixed |
| MED-40 | core/db/secrets/telemetry bugs | various | db/test/repositories/review-regressions.integration.test.ts | fixed (new migration 0006; listForPrincipal query count not reduced) |
| MED-41 | auth/limits/guards/overrides/egress bugs | various | auth, limits, guards, sandbox review-regressions + scim.test | fixed (mapResourceRead unprefixed URIs left: documented, tested behavior) |
| MED-42 | unbounded caches, cursor cycle | mcp-upstream | mcp-upstream/test/review-regressions.test.ts | fixed (cursor cycle tested; cache bounds added without tests) |
| MED-43 | filtered pagination, backup insertRows, version test | api, server | api/test/review-regressions + server/test/review-misc | fixed |
| MED-44-CI | workflow injection, step order, outputs, turbo env | .github, turbo | testkit/test/review-ci.test.ts | fixed (workflows not run on GitHub) |
| MED-44-web | frontend medium bugs (incl. M9 chart filters) | web | web review-web*.test.tsx | partly fixed (not done: unbatched fan-outs, ScopedEditor extra fetch, overrides-tab stale preview) |
| M2 | list cache extends TTL, misses invalidation | mcp-upstream | mcp-upstream/test/review-regressions.test.ts | fixed |
| M3 | endpoint invalidation reuses pending compile | router | router/test/review-regressions.test.ts | fixed |
| M4 | pin re-verification not wired | server | server/test/review-scheduler.test.ts | fixed |
| M5 | hourly source sync and auto-install triggers missing | server, api | server/test/review-scheduler.test.ts | fixed |
| M6 | marketplace pin pairs unrelated version | api, db | api/test/review-regressions.test.ts | fixed (checked on write + guard in assembly; no storage constraint) |
| M7 | promotion/mirror push escape transaction | api | api/test/review-regressions.test.ts | partly fixed (promotion now transactional; mirror push left inline, it is an idempotent force push) |
| M8 | stale lease renewal removes new owner | mcp-upstream | mcp-upstream/test/review-regressions.test.ts | fixed |
| M11 | runner line splitting depends on chunking | runner | runner/test/review-regressions.test.ts | fixed |
| M12 | monthly fallback quota resets at 24 days | limits | limits/test/review-regressions.test.ts | fixed |
| LOW-01 | `new Date()` in server handlers instead of the injected clock | server | - | not done |
| LOW-02 | hard-coded time and env in secrets and db | secrets, db | - | not done (the cited functions mostly accept `now`/`env` already) |
| LOW-03 | direct `process.env`/`process.pid` reads | plugins, sandbox | - | not done |
| LOW-04 | `performance.now()` despite injected clocks | router, mcp, policy | - | not changed on purpose: durations need a monotonic clock |
| LOW-05 | decorateOpenApi mutates input | api | - | not done |
| LOW-06 | toMe reads localStorage | web | web review-web-low | fixed |
| LOW-07 | usage read bypasses degraded mode; lease expiry shortened | limits | limits review-low | fixed |
| LOW-08 | unbounded judge token loop; sync prompt read | guards | guards review-low | loop fixed; prompt read once per guard, left |
| LOW-09 | CIMD note masks errors; cached rejected hash; lost last-used | auth | auth review-low | fixed |
| LOW-10 | unbounded module caches | limits, overrides | limits, overrides review-low | fixed for glob caches; time-zone formatters are bounded by the zone list |
| LOW-11 | two divergent claim mappers | auth | auth review-low | group, name and path reading now shared |
| LOW-12 | request-state time unit | core | core review-low | fixed (`nowSeconds`) |
| LOW-13 | AEAD / org settings | core | core | fixed; partial settings section is rejected on purpose (test 19.2) |
| LOW-14 | rollup order, audit diff, two-query ETag, search | telemetry, db | telemetry, db review-low | first three fixed; rollup key matches the table's primary key; search loading ids not changed |
| LOW-15 | proxy password not redacted alone | runner | runner review-low | fixed |
| LOW-16 | sandbox, credential, scripts, testkit edge cases | various | review-low (sandbox, credential), scripts | fixed; listener on `listen` kept (benign); testkit timer unref'd without a test |
| LOW-17 | password JSDoc; array filter uses first value | api, server | server review-low | fixed |
| LOW-18 | web edge cases | web | web review-web-low | fixed; bell-stays-open not reproduced; keeping one unplaced form error is tested behaviour, left |
| LOW-19 | dead schemas, double toProblem, heartbeat | api | existing api tests | fixed (no new test) |
| LOW-20 | duplicated form parser, per-tick services, comment | server | existing server tests | fixed (no new test) |
| LOW-21 | duplicated body and lockfile readers; link entries checked | plugins, registry | registry review-low | link bug fixed; duplication and dead `c.variables` left |
| LOW-22 | RegExp recompiled, O(n^2) spreads | plugins, registry, router | - | not done |
| LOW-23 | duplicated compact helpers | overrides | existing overrides tests | fixed |
| LOW-24 | duplicated checks, double parse, array shift | sandbox | - | not done |
| L1 | setup decisions diverge | server, core | core review-low-setup | auto-install and catalog route share one rule; registry install left as is |
| L2 | hidden time and mutation in transforms | web, api | api review-low, web review-a11y | release sort and hidden clock fixed; series builders not merged |
| L3 + INFO-09 | `as never` casts | server | typecheck | the L3 casts removed; other INFO-09 casts not done |
| L4 | golden test approves a missing baseline | plugins, turbo | plugins review-low, testkit review-ci | fixed |
| L5 | usage loses dimensions | server, web | - | not done: needs a decision on what the counts mean |
| INFO-01 | periodWindow repeats work | limits | - | not done |
| INFO-02 | id timestamps unchecked; misc | core, secrets | core review-low-ids | id validation fixed; rest not done |
| INFO-03 | empty OR query, catalog slug check, delete audit | db | - | not done: API allows 63-char catalog slugs; `deleteById` has no callers found |
| INFO-04 | gateway token type, emailDomain, token paging | server, api | server review-low | token type fixed; emailDomain and `/tokens` paging not done |
| INFO-05 | inline `select` defeats memo | web | - | not done (findings hook fixed under MED-44) |
| INFO-06 | unmemoized validation | web | - | not done |
| INFO-07 | duplicated web helpers | web | - | not done |
| INFO-08 | a11y: errors, duplicate label, diff tone | web | web review-a11y | fixed (label change without its own test) |
| INFO-10 | cross-cutting helper consolidation | various | - | not done |
| NEW-01 | `subscriptions/listen` acknowledged before the upstream was listened to (lost updates); refused subscriptions acknowledged; concurrent joins returned early and leaked a stream. Found through a flaky test, not in either review | mcp-downstream, mcp-upstream | listen-adapter.test.ts, mcp-upstream review-listen.test.ts, matrix-modern | fixed |
