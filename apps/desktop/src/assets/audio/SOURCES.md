# 番茄钟背景音来源

全部来自 Freesound，许可证均为 CC0 1.0（公共领域，可商用、无需署名）。

| 文件        | 原始素材                                                                             | 截取起点 |
| ----------- | ------------------------------------------------------------------------------------ | -------- |
| rain.ogg    | [downpour01.aiff](https://freesound.org/s/190546/) · klangfabrik                     | 78s      |
| brook.ogg   | [small stream forest](https://freesound.org/s/197023/) · Yuval                       | 48s      |
| birds.ogg   | [sfx_amb_forest_spring_afternoon-01](https://freesound.org/s/385280/) · bajko        | 33s      |
| autumn.ogg  | [Autumn wind grabbs the trees](https://freesound.org/s/403764/) · straget            | 124s     |
| tide.ogg    | [Seawash (calm)](https://freesound.org/s/176617/) · craiggroshek                     | 22s      |
| summer.ogg  | [InsectsSummerSwellingAug16th2013](https://freesound.org/s/198237/) · kvgarlic       | 22s      |
| cafe.ogg    | [coffee shop ambience](https://freesound.org/s/370973/) · waweee                     | 94s      |
| bonfire.ogg | [Fireplace for Six Minutes (Stereo)](https://freesound.org/s/496130/) · petebuchwald | 202s     |

## 处理方式

每个文件从截取起点取 94 秒，烘焙成 90 秒的无缝循环：末尾 4 秒与开头 4 秒用等功率曲线（qsin）交叉淡化，所以文件结尾逐采样接回开头。响度统一到 -30 LUFS（峰值不超过 -1 dBFS），编码为 Ogg Opus 96 kbps、48 kHz，保留原始声道数（cafe.ogg 的原始录音是单声道，其余为立体声）。
