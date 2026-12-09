declare module 'proper-lockfile' {
  interface Options {
    realpath: boolean;
    stale: number;
    update: number;
    retries: number;
  }

  function lock(path: string, options: Options): Promise<() => Promise<void>>;
  const properLockfile: { lock: typeof lock };
  export default properLockfile;
}
