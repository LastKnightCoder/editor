export * from "../../src/page/PageProvider";

export function usePage() {
  return {
    navigator: {
      push: () => {
        throw new Error("基准夹具不执行页面导航");
      },
    },
  };
}
