// Git holds none of the phone's generated files, and without them Swift only names types it cannot find. The record is
// written last (scripts/phone-files.ts), so a set stopped partway is refused here too.
#if !__has_include("../../../../../.phone-files")
#error "The phone's generated files are not all written in this checkout. Run node scripts/phone-files.ts at its root, then build again."
#endif

void infinitary_libtailscale_shim(void) {}
