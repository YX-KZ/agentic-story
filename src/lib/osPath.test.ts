import { describe, expect, it } from "vitest";
import { fileManagerName, isAbsolutePath, nativePath } from "./osPath";

describe("nativePath", () => {
  it("gives a mixed Windows path backslashes throughout", () => {
    expect(nativePath("C:\\Users\\me\\stories\\_showcase\\media/portrait_smile.png")).toBe(
      "C:\\Users\\me\\stories\\_showcase\\media\\portrait_smile.png",
    );
    expect(nativePath("D:/stories/x/a.png")).toBe("D:\\stories\\x\\a.png");
  });

  it("keeps a network share's leading double backslash", () => {
    expect(nativePath("\\\\nas\\share\\stories/x/a.png")).toBe("\\\\nas\\share\\stories\\x\\a.png");
  });

  it("leaves a macOS or Linux path alone, backslash in a name included", () => {
    expect(nativePath("/home/me/stories/x/media/a.png")).toBe("/home/me/stories/x/media/a.png");
    expect(nativePath("/home/me/odd\\name.png")).toBe("/home/me/odd\\name.png");
  });
});

describe("isAbsolutePath", () => {
  it("knows a full path on any OS from a relative name", () => {
    expect(isAbsolutePath("C:\\stories\\x\\a.png")).toBe(true);
    expect(isAbsolutePath("D:/stories/x/a.png")).toBe(true);
    expect(isAbsolutePath("\\\\nas\\share\\a.png")).toBe(true);
    expect(isAbsolutePath("/home/me/a.png")).toBe(true);
    expect(isAbsolutePath("media/a.png")).toBe(false);
    expect(isAbsolutePath("a.png")).toBe(false);
  });
});

describe("fileManagerName", () => {
  it("names the OS's own file manager", () => {
    expect(fileManagerName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131")).toBe("Explorer");
    expect(fileManagerName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15")).toBe("Finder");
    expect(fileManagerName("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toBe("file manager");
  });
});
