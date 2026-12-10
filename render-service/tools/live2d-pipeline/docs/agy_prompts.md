# 可选拆件提示词：Arona 示例

仅保留提示词及输入/输出对应关系；不含原始命令日志、素材或响应。将输出 PNG 放到角色配置的 `parts_dir`。逐张检查比例、透明度和对齐；批量响应的图片次序也须核对。文字只供选取和改写；使用其他角色时请替换外观描述，并检查发带、光环和四肢图层要求。

## 母版（输入：有权使用的正面参考图；提取为 `00_master_base.png`）

Create a clean, crisp 2D anime cel-shaded Live2D-ready full-body character standing sheet of Arona from Blue Archive based on this reference image. Facing straight forward symmetrically in a neutral upright A-pose with arms relaxed slightly away from her sides (NO umbrella, NO props in hands), gentle neutral closed smile, looking straight at the viewer. Keep her exact design: light-cyan bob hair with soft pink inner-tip highlights and a small thin braid on the viewer-right side, white rabbit-ear ribbon headband, glowing cyan ring halo floating cleanly above her head, blue cropped sailor cardigan, white sailor collar with white bow, choker, white pleated skirt with tiny pastel star trim, bare legs, and white sneakers with ribbon ties. Full body from halo tip down to sneakers centered vertically and horizontally with comfortable empty transparent padding on all four sides, crisp clean linework, flat cel shading, pure transparent RGBA background, zero drop shadow, zero floor shadow.

## 头发、光环和发带（输入：母版；提取为 `hair_layer_0..3.png`）

Decompose the hair and head accessories of this character into 4 separate full-canvas registered transparent RGBA PNG layers, keeping every element at its exact original pixel position, scale, and art style on the full 2:3 canvas: (1) ONLY the glowing cyan floating ring halo above the head, (2) ONLY the white rabbit-ear ribbon headband (with band around the head), (3) ONLY the front bangs, forehead locks, and thin cheek-framing front hair locks (including the small side braid on the viewer-right side), and (4) ONLY the back bob hair behind the head and shoulders with the occluded area where the face/head/neck sat seamlessly filled in with matching light-cyan and pink inner hair shading. Remove the face, eyes, mouth, and body from all 4 layers. Pure transparent background on all layers.

## 身体（输入：母版；提取为 `body_torso.png`）

Isolate ONLY the character's body from the neck down (neck, choker, white sailor collar with bow, blue cropped cardigan, arms, hands, white pleated skirt, legs, and white ribbon sneakers) at the exact same pixel position, scale, and proportions on this 2:3 canvas. Completely remove the head, face, hair, braid, headband, and halo. Smoothly extend the bare skin of the top of the neck upward by about 35 pixels behind where the chin and jawline sit so head tilts never leave a gap. Crisp cel-shaded edges on a pure transparent RGBA background, zero drop shadow.

## 光脸件（输入：母版；提取为 `head_face.png`）

Isolate ONLY the character's clean bare head shape, face skin, jawline, and ears at the exact same pixel position, scale, and proportions on this 2:3 canvas. Smoothly fill the entire forehead and upper skull with clean matching skin tone. Completely remove ALL hair, bangs, side locks, braid, headband, halo, eyes, eyebrows, eyelashes, nose, mouth, cheek blush, and the entire body/neck below the chin. Crisp outline around the chin, cheeks, and ears on a pure transparent RGBA background.

## 五官参考（输入：母版；提取为 `00_bare_face_ref.png`）

Using this character's exact head position, face proportions, and art style on the full 2:3 canvas, show ONLY the bare hairless head/face (from chin to forehead, plus ears) with ALL hair, bangs, headband, halo, and body completely removed — and reveal BOTH eyes completely open and symmetrical (keep the viewer-left sparkly blue eye in its exact original position and draw a matching symmetrical viewer-right sparkly blue eye uncovered by hair), both matching light-cyan eyebrows visible, and change the mouth into a cute small open happy anime smile (pink/coral interior with clean outline) at the exact same mouth position. Pure transparent RGBA background, same exact pixel coordinates and scale.

## 五官分层（输入：五官参考；提取为 `face_layer_0..3.png`）

Decompose the eyes and eyebrows of this face image into 4 separate full-canvas registered transparent RGBA PNG layers, keeping every feature at its exact original pixel position, scale, and art style on the full 2:3 canvas: (1) ONLY the white eye sclera shapes for both left and right eyes (clean solid white/off-white eye-white ovals behind the irises, with pupils, lashes, brows, skin, and mouth completely removed), (2) ONLY the two sparkly blue irises with pupils and starlight highlights for both eyes (clean complete circular/oval irises with whites, lashes, brows, skin, and mouth removed), (3) ONLY the dark upper eyelashes, double-lid creases, and subtle lower lash lines for both eyes (scleras, irises, brows, skin, and mouth removed), and (4) ONLY the two light-blue eyebrows (eyes, skin, and mouth removed). Pure transparent background on all 4 layers.

## 张嘴（输入：五官参考；提取为 `mouth_open.png`）

Isolate ONLY the small open happy anime mouth (pink/coral interior and clean mouth outline) at its exact original pixel position and scale on this 2:3 canvas. Completely remove all skin, face outline, ears, eyes, eyebrows, nose, and blush. Pure transparent RGBA background, zero drop shadow.

## 闭嘴（输入：母版；提取为 `mouth_closed.png`）

Isolate ONLY the small closed gentle smile mouth line (plus the tiny subtle dot nose just above it if present) at its exact original pixel position and scale on this 2:3 canvas. Completely remove all skin, face outline, ears, hair, eyes, eyebrows, blush, headband, halo, and body. Pure transparent RGBA background, zero drop shadow.

## 无臂躯干（输入：身体；提取为 `body_torso_armless.png`）

Keep the exact 2:3 canvas, pixel position, scale, neck, choker, white sailor collar, white bow, blue cropped sailor jacket front, white pleated skirt, legs, and white sneakers from this input sprite, but completely remove BOTH arms, BOTH blue sleeves, BOTH white buttoned cuffs, and BOTH hands. Cleanly complete the blue jacket side edges and armholes tucked slightly behind/under the sailor collar, and cleanly complete the left and right outer edges of the white pleated skirt where the sleeves overlapped. Exact same art style, cel-shaded lines, colors, and pixel position; pure transparent RGBA background, zero drop shadow.

### 普拉娜半披外套专用（替换上面的阿罗娜提示词）

> Use the original Plana body sprite as the reference. Keep the exact 2:3 canvas, original scale and pixel alignment. Preserve the neck, choker, sailor collar, white tie, skirt and legs. In the upper torso, keep only the inner black sailor uniform between the shoulder seams. Completely remove BOTH arms, hands, cuffs and sleeves, **including any open jacket or cardigan panels that hang outside the ribcage or past the armpits**. Do not leave an empty sleeve, stray flap, or arm-shaped silhouette on the torso layer. Reconstruct the hidden inner-uniform edges and armholes where the sleeves overlapped. Match the original linework and colors; transparent RGBA background, no drop shadow.

如需保留半披外套的空袖或垂片，单独出图，不要画进 `body_torso_armless.png`。

## 上下臂和手（输入：身体；提取为 `arms_layer_0..2.png`）

Decompose ONLY the character's two arms from this body sprite into 3 separate full-canvas registered transparent RGBA PNG layers on the exact same 2:3 canvas, completely removing the neck, sailor collar, white bow, jacket torso front, white pleated skirt, legs, and sneakers from all 3 layers: (1) ONLY the left and right upper blue sleeves from the shoulder down to just past the elbow crease, extending a smooth rounded semicircular blue shoulder cap ~25px inward at the top of each shoulder (to tuck behind the sailor collar) and a smooth rounded elbow cap ~20px past the elbow joint; (2) ONLY the left and right puffy lower blue sleeves and white buttoned cuffs from just above the elbow crease down to the wrist opening, with a smooth rounded upper elbow cap ~20px above the elbow joint and cleanly closed inner puffy-sleeve edges where they overlapped the skirt; (3) ONLY the left and right open pale-skin hands from wrist to fingertips, extending each wrist ~20px upward inside where the white cuff sits so wrist rotation never leaves a gap. Keep exact original pixel positions, scale, faceted cyan shading, and cel-shaded line art on a pure transparent RGBA background on all 3 layers.

## 指向手（输入：身体 + 张开的手；提取为 `hands_point.png`）

Keeping the exact same 2:3 full-canvas wrist positions, scale, pale-pink anime skin tone, and cel-shaded line art as the open hands in the second reference image (and positioned at the cuffs of the first reference), draw ONLY pointing hands for both the viewer-left and viewer-right hands on a pure transparent RGBA background (completely remove the body, neck, collar, jacket, sleeves, cuffs, skirt, and legs). Each hand must start at the exact same wrist position and width with a smooth ~20px wrist extension tucked into the cuff, and extend its index finger straight outward-downward along the arm axis, with the other three fingers naturally curled into the palm and the thumb resting cleanly alongside. Clean dark-brown/gray cel-shaded outlines matching the anime style, zero cyan or white fringe, pure transparent RGBA background.
