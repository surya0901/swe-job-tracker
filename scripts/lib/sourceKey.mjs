// A source's stable identity inside job ids: board token, Workday tenant, or
// host for Oracle/Eightfold. (Before Dec 2026 Oracle and Eightfold sources had
// no key and their ids read "oracle:undefined:123"; legacySourceKey rebuilds
// that so old ids can be migrated instead of looking like new postings.)
export function sourceKey(source) {
  return source.token ?? source.tenant ?? source.host ?? source.domain ?? source.site
}
export function legacySourceKey(source) {
  return source.token ?? source.tenant
}
