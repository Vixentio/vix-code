// npm uses exact lockfile expressions. Cargo uses identifiers in SPDX expressions.
// Each licence here lets Vix Code (AGPL-3.0-only) ship the code: the permissive ones combine with it, MPL-2.0 through its
// section 3.3 (no crate here carries the "Incompatible With Secondary Licenses" notice), and the OFL-1.1 fonts ship as
// separate font files beside the program, not combined into it.
const common = ["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "OFL-1.1"];
export const npmLicences = new Set([...common, "Apache-2.0 OR MIT"]);
export const crateLicences = new Set([...common, "Unicode-3.0", "Zlib", "CDLA-Permissive-2.0", "MPL-2.0"]);

export function shippedPackages(lock) {
  return Object.entries(lock).filter(([path, entry]) => path.includes("node_modules/") && !entry.dev && !entry.link);
}
