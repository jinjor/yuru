import Type from "typebox";

export interface DirectoryEntry {
  path: string;
  absolutePath: string;
  name: string;
  kind: "file" | "directory";
}

const AbsolutePath = Type.String();
const RelativePath = Type.String();

export const filesystemContract = {
  invokes: {
    "filesystem:showPathMenu": {
      args: Type.Tuple([AbsolutePath, Type.Union([RelativePath, Type.Null()])]),
      result: Type.Unsafe<void>({}),
    },
  },
  channels: {
    "filesystem:directory": {
      params: Type.Tuple([AbsolutePath, RelativePath]),
      value: Type.Unsafe<DirectoryEntry[] | null>({}),
    },
  },
};
