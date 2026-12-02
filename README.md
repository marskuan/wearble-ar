# Wearble · AR 試戴

**線上試戴：** https://marskuan.github.io/wearble-ar/ （手機、電腦都能開，按「開啟攝影機」；沒有攝影機可按「看示範影片」）

| 轉頭 45° | 側臉 | 轉到另一側（被頭擋住） |
|---|---|---|
| ![](test/final_2_turn45.jpg) | ![](test/final_3_profile.jpg) | ![](test/final_4_other_side_hidden.jpg) |

<sub>每張左半是網頁 AR、右半是 Blender 算的標準答案。</sub>

用攝影機偵測臉部、推算左耳位置，把 Wearble（`20261201 - CMF Refined White Seam.blend`）戴到耳朵上，並跟著頭轉動。
6 顆 pixel 燈照 .blend 裡的驅動器公式做「Status Wave」呼吸（4 秒一輪、依序錯開）。

## 怎麼開

- **線上**：直接開上面的網址（GitHub Pages，已是 https，手機可以用攝影機）。
- **本機**：雙擊 `開啟AR.cmd`，瀏覽器會自動開 `http://localhost:5173`，按「開啟攝影機」。
- **手機**（和電腦連同一個 Wi-Fi）：先在電腦開著 `開啟AR.cmd`，手機開視窗裡印出的 `https://192.168.x.x:5443`。
  第一次會出現「不安全連線」，點「進階 → 繼續前往」。這是自簽憑證，只在你家網路內有效。
- **用影片測試**：`http://localhost:5173/?src=test/test_head.mp4&contain&fov=39.6`

## 調位置／大小（右上「調整」）

| 滑桿 | 作用 |
|---|---|
| 配戴：左耳／右耳／雙耳 | 設計是戴左耳；右耳是鏡像 |
| 位置 左右／上下／前後（cm） | 整個裝置平移。耳朵比較前面的人，「前後」往 + 調 |
| 角度 俯仰／左右轉／傾斜 | 繞裝置中心轉 |
| 裝置大小 | 50–160% |
| 燈光 | pixel 呼吸燈亮度 |
| 遮擋：頭大小 | 頭比較大的人調大，耳後的部分才會被擋住 |
| 顯示遮擋頭 | 半透明顯示看不見的遮擋頭，對位時用 |
| 鏡頭視角 | 筆電前鏡頭約 60–70°，手機前鏡頭約 70–80°。設對了，遠近感才準 |
| 平滑 | 越大越穩，但跟手越慢 |

- 滑桿**雙擊**可以單獨歸零，「重設」則全部回到預設。
- 設定會存在瀏覽器裡，「複製參數」可以把目前數值複製下來。

## 原理

1. MediaPipe Face Landmarker 抓 468 個臉部點。
2. 取不太受表情影響的 60 個點（額頭、鼻樑、眼角、顴骨、臉側），用相似轉換對到 MediaPipe 的「標準臉」，得到頭的位置、旋轉和大小。
3. 解出的頭中心放在相機前 z=0 平面，搭配透視相機，耳朵這種在臉後方的東西才會照真實鏡頭縮小。
4. `assets/wearble.glb` 已經在標準臉座標裡，包含：
   - Wearble 零件
   - 一顆看不見、只寫深度的「遮擋頭」：頭模往內縮 2.5 mm，耳朵附近只縮 0.8 mm。

   轉頭時，耳後的部分就會被頭和耳朵擋住。

## 重新產生模型（改了 .blend 之後）

```
"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" -b "<CMF Refined White Seam.blend>" --python tools\build_wearble_ar.py -- "<這個資料夾>" [--check] [--video]
```

- 唯讀開檔，不會存回 .blend。參數都在檔頭的 `P`。
- 腳本會用 ICP 把標準臉對上 .blend 裡的 `women model` 頭模（誤差 1.8 mm），在頭模上找左耳，把 Wearble 依「C 形開口包住耳朵、燈朝外」戴上去。
- `mp_bias` 是 MediaPipe 的系統偏差校正。它是用測試影片已知的相機姿態算出來的：重投影誤差 23 px → 16 px。
- `--check` 會在 test/ 算驗證圖，`--video` 會算測試影片（不戴／戴裝置各一段）。

## 已知限制

- 耳朵位置是從臉推算的，不是直接辨識耳朵。每個人耳朵前後位置不同，需要用「前後」「上下」微調。
- 側臉超過約 60° 時，MediaPipe 會低估轉頭角度，裝置會偏前約 1 cm。超過約 75° 會抓不到臉，裝置就會隱藏。
- 頭髮蓋住耳朵時，裝置仍會畫在頭髮上面，遮擋頭只擋得住光頭的形狀。

## 第三方授權

- [three.js](https://threejs.org/)：MIT，見 `vendor/three/LICENSE`
- [MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe)，包含 `face_landmarker.task`、`canonical_face_model.obj`：Apache-2.0，見 `vendor/mediapipe/LICENSE`
