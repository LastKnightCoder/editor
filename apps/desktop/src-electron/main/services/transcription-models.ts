export const MODEL_CONFIG: Record<
  string,
  {
    modelscope: string;
    huggingface: string;
    /** 仅下载仓库内这些文件（缺省整仓下载）；whisper.cpp 镜像仓是多模型共仓，必须指定单文件 */
    modelscopeFiles?: string[];
    huggingfaceFiles?: string[];
    label: string;
    size: string;
    description: string;
    recommended?: boolean;
    /** 引擎：faster-whisper 使用 CTranslate2 模型（Windows 预编译程序），whisper-cpp 使用 ggml 模型（macOS） */
    engine: "faster-whisper" | "whisper-cpp";
    /** 模型内用于判断已下载的标志文件 */
    markerFile?: string;
    /** 平台门控（缺省为全平台） */
    platforms?: string[];
  }
> = {
  "faster-whisper-tiny": {
    modelscope: "pengzhendong/faster-whisper-tiny",
    huggingface: "Systran/faster-whisper-tiny",
    label: "Tiny",
    size: "75MB",
    description: "最快，准确度较低",
    engine: "faster-whisper",
    platforms: ["win32"],
  },
  "faster-whisper-base": {
    modelscope: "pengzhendong/faster-whisper-base",
    huggingface: "Systran/faster-whisper-base",
    label: "Base",
    size: "150MB",
    description: "推荐，平衡速度和准确度",
    recommended: true,
    engine: "faster-whisper",
    platforms: ["win32"],
  },
  "faster-whisper-small": {
    modelscope: "pengzhendong/faster-whisper-small",
    huggingface: "Systran/faster-whisper-small",
    label: "Small",
    size: "500MB",
    description: "更高准确度",
    engine: "faster-whisper",
    platforms: ["win32"],
  },
  "faster-whisper-medium": {
    modelscope: "pengzhendong/faster-whisper-medium",
    huggingface: "Systran/faster-whisper-medium",
    label: "Medium",
    size: "1.5GB",
    description: "专业级准确度",
    engine: "faster-whisper",
    platforms: ["win32"],
  },
  "faster-whisper-large-v1": {
    modelscope: "pengzhendong/faster-whisper-large-v1",
    huggingface: "Systran/faster-whisper-large-v1",
    label: "Large-v1",
    size: "3GB",
    description: "高准确度",
    engine: "faster-whisper",
    platforms: ["win32"],
  },
  "faster-whisper-large-v2": {
    modelscope: "pengzhendong/faster-whisper-large-v2",
    huggingface: "Systran/faster-whisper-large-v2",
    label: "Large-v2",
    size: "3GB",
    description: "更高准确度",
    engine: "faster-whisper",
    platforms: ["win32"],
  },
  "faster-whisper-large-v3": {
    modelscope: "pengzhendong/faster-whisper-large-v3",
    huggingface: "Systran/faster-whisper-large-v3",
    label: "Large-v3",
    size: "3GB",
    description: "最高准确度",
    engine: "faster-whisper",
    platforms: ["win32"],
  },
  // 原 pengzhendong/whisper.cpp-* 分仓库已在 ModelScope 下架（record not found），
  // HF 的 ggerganov/whisper.<size> 分仓库也已合并进 ggerganov/whisper.cpp 单仓库，
  // 两端均改用共仓镜像 + 单文件下载（whisper.cpp-base 等镜像已实测可下载）
  "whisper-cpp-tiny": {
    modelscope: "iceCream2025/whisper.cpp",
    modelscopeFiles: ["ggml-tiny.bin"],
    huggingface: "ggerganov/whisper.cpp",
    huggingfaceFiles: ["ggml-tiny.bin"],
    label: "Tiny",
    size: "75MB",
    description: "最快，准确度较低",
    engine: "whisper-cpp",
    markerFile: "ggml-tiny.bin",
    platforms: ["darwin"],
  },
  "whisper-cpp-base": {
    modelscope: "iceCream2025/whisper.cpp",
    modelscopeFiles: ["ggml-base.bin"],
    huggingface: "ggerganov/whisper.cpp",
    huggingfaceFiles: ["ggml-base.bin"],
    label: "Base",
    size: "142MB",
    description: "推荐，平衡速度和准确度",
    recommended: true,
    engine: "whisper-cpp",
    markerFile: "ggml-base.bin",
    platforms: ["darwin"],
  },
  "whisper-cpp-small": {
    modelscope: "iceCream2025/whisper.cpp",
    modelscopeFiles: ["ggml-small.bin"],
    huggingface: "ggerganov/whisper.cpp",
    huggingfaceFiles: ["ggml-small.bin"],
    label: "Small",
    size: "466MB",
    description: "更高准确度",
    engine: "whisper-cpp",
    markerFile: "ggml-small.bin",
    platforms: ["darwin"],
  },
  "whisper-cpp-medium": {
    modelscope: "iceCream2025/whisper.cpp",
    modelscopeFiles: ["ggml-medium.bin"],
    huggingface: "ggerganov/whisper.cpp",
    huggingfaceFiles: ["ggml-medium.bin"],
    label: "Medium",
    size: "1.5GB",
    description: "专业级准确度",
    engine: "whisper-cpp",
    markerFile: "ggml-medium.bin",
    platforms: ["darwin"],
  },
  "whisper-cpp-large-v3": {
    modelscope: "iceCream2025/whisper.cpp",
    modelscopeFiles: ["ggml-large-v3.bin"],
    huggingface: "ggerganov/whisper.cpp",
    huggingfaceFiles: ["ggml-large-v3.bin"],
    label: "Large-v3",
    size: "3GB",
    description: "最高准确度",
    engine: "whisper-cpp",
    markerFile: "ggml-large-v3.bin",
    platforms: ["darwin"],
  },
};
