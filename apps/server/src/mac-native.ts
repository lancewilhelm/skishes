import { dlopen, FFIType, ptr, read, type Pointer } from "bun:ffi";

/**
 * libSystem calls that Node and Bun do not offer, for macOS only. Skishes uses them to
 * find the processes that one of its runs left behind (`run-scope.ts`) and to work inside
 * a folder that it holds open (`pinned-fs.ts`). The library loads on first use.
 */
export interface MacNative {
  /** The IDs of every process on the machine. */
  listPids(): Int32Array;
  /**
   * Whether the process's sandbox would let it read the data of an existing file. A process
   * outside every sandbox may read anything. False when the process is gone.
   */
  sandboxAllowsRead(pid: number, path: string): boolean;
  openat(dirfd: number, name: string, flags: number): number;
  renameat(fromDirfd: number, from: string, toDirfd: number, to: string): number;
  mkdirat(dirfd: number, name: string, mode: number): number;
  /** Removes a file, not a folder. */
  unlinkat(dirfd: number, name: string): number;
  /** The error number of the last failed call. */
  errno(): number;
}

const LIBSYSTEM = "/usr/lib/libSystem.B.dylib";
const SANDBOX_FILTER_PATH = 1;
/** Leaves no report in the system log for a check that the sandbox denies. */
const SANDBOX_CHECK_NO_REPORT = 0x40000000;

let loaded: MacNative | undefined;

export function macNative(): MacNative {
  if (process.platform !== "darwin") throw new Error("These calls exist only on macOS.");
  return (loaded ??= load());
}

function load(): MacNative {
  const lib = dlopen(LIBSYSTEM, {
    proc_listallpids: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    openat: { args: [FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    renameat: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    mkdirat: { args: [FFIType.i32, FFIType.ptr, FFIType.u16], returns: FFIType.i32 },
    unlinkat: { args: [FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    __error: { args: [], returns: FFIType.ptr },
  });
  const sandboxCheck = loadSandboxCheck();
  const symbols = lib.symbols;
  const keep: Buffer[] = [];
  const text = (value: string): Pointer => {
    const bytes = Buffer.from(`${value}\0`);
    keep.push(bytes);
    return ptr(bytes);
  };
  const call = <T>(run: () => T): T => {
    try {
      return run();
    } finally {
      keep.length = 0;
    }
  };
  const readOperation = Buffer.from("file-read-data\0");
  let pids = new Int32Array(4096);

  return {
    listPids() {
      for (;;) {
        const count = symbols.proc_listallpids(ptr(pids), pids.byteLength);
        if (count < 0) throw new Error("macOS did not list its processes.");
        if (count < pids.length) return pids.slice(0, count);
        pids = new Int32Array(pids.length * 2);
      }
    },
    sandboxAllowsRead(pid, path) {
      return call(() => sandboxCheck(pid, ptr(readOperation), SANDBOX_FILTER_PATH | SANDBOX_CHECK_NO_REPORT, text(path)) === 0);
    },
    openat: (dirfd, name, flags) => call(() => symbols.openat(dirfd, text(name), flags)),
    renameat: (fromDirfd, from, toDirfd, to) => call(() => symbols.renameat(fromDirfd, text(from), toDirfd, text(to))),
    mkdirat: (dirfd, name, mode) => call(() => symbols.mkdirat(dirfd, text(name), mode)),
    unlinkat: (dirfd, name) => call(() => symbols.unlinkat(dirfd, text(name), 0)),
    errno: () => read.i32(symbols.__error()!, 0),
  };
}

type SandboxCheck = (pid: number, operation: Pointer, type: number, path: Pointer) => number;

/**
 * `sandbox_check(pid, operation, type, ...)` takes the path as a variadic argument. On Apple's
 * arm64 ABI, variadic arguments go on the stack, never in registers, so the call declares five
 * unused register arguments and puts the path ninth, where the first stack argument goes. On
 * x86-64, variadic arguments use the same registers as fixed ones.
 */
function loadSandboxCheck(): SandboxCheck {
  if (process.arch === "arm64") {
    const { symbols } = dlopen(LIBSYSTEM, {
      sandbox_check: {
        args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.ptr],
        returns: FFIType.i32,
      },
    });
    return (pid, operation, type, path) => symbols.sandbox_check(pid, operation, type, 0n, 0n, 0n, 0n, 0n, path);
  }
  const { symbols } = dlopen(LIBSYSTEM, {
    sandbox_check: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
  });
  return (pid, operation, type, path) => symbols.sandbox_check(pid, operation, type, path);
}
