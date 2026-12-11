import sys
p = sys.argv[1]; s = open(p).read()
old = """  const changesData = input.dataSourceId !== undefined && input.dataSourceId !== api.dataSourceId;
  if (changesData) await checkDataSource(api.organizationId, input.dataSourceId!);"""
new = """  // Any data source in the request is checked INSIDE the lock below: `api` was read before this request's
  // transaction, so its dataSourceId may already be stale (a parallel PATCH switched it). Comparing with it
  // here once skipped the guard and let an API end on data without a column its design sends (found 9.2b:
  // the 3.6 race check failed 2 in 18 runs under load).
  const changesData = input.dataSourceId !== undefined;
  if (changesData && input.dataSourceId !== api.dataSourceId) await checkDataSource(api.organizationId, input.dataSourceId!);"""
if new in s: print("already patched"); sys.exit(0)
assert s.count(old) == 1, "the two lines were not found exactly once: nothing changed"
open(p, "w").write(s.replace(old, new)); print("patched apis.service.ts")
