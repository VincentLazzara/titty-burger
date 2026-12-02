# S6 — Which rembg model gives acceptable cut-outs within the home box's time and memory?

2026-10-05 · Claude (WP-0.2 agent) · Apple M4 Max, 16 cores, 128 GB, macOS 27.0 (26A428). **This Mac stands in for the home box.** The real home box is not measured. · rembg 2.0.85, onnxruntime 1.30.0, numpy 2.5.3, Pillow 12.3.0, psutil 7.2.2, Python 3.12.14, uv 0.12.19. Every run used `CPUExecutionProvider` only (no CoreML).

Status: done on the stand-in box. Re-run on the real box before WP-3.5 sets the container limit (see Follow-ups).

## Question

Which `rembg` model gives acceptable cut-outs for product photos, and what time and memory does it need on the worker host? Candidates: `birefnet-general-lite` and `isnet-general-use`, each selected with an explicit `model_name`.

## Method

Code is in `spikes/S6/`. It is throwaway code and not tested in CI.

- **Setup.** `uv venv` in `spikes/S6/.venv`. `requirements.in` pins `rembg[cpu]==2.0.85`; `requirements.txt` pins the full tree. `U2NET_HOME=spikes/S6/.models` keeps the model files out of `~`.
- **Images.** 20 photos from Wikimedia Commons. Each file is CC0 or public domain on its Commons page; `fetch_images.py` refuses any other licence. `manifest.json` lists the files and `sources.json` records the page URL, licence, author, credit and sizes. Groups: furniture 4, shoes 3, clothing on mannequins 3, small objects 5, cluttered backgrounds 5. The cluttered group is the hard set: furniture, shoes, a bag and a lamp in rooms, on rugs and at a market stall. No image was composited or edited. The script scales each image to a 1600 px long edge (a size close to a listing cover) and the benchmark records the size.
- **Download note.** Commons returned HTTP 429 for full-size downloads. 13 of the 20 files are 1920 px Commons thumbnails, scaled down to 1600 px here. The other 7 are the originals, and the script checked their SHA-1 against Commons. The SHA-1 in `sources.json` always names the original, so it was **not** checked for the 13 thumbnails. `sources.json` has a `fetched` field for each image.
- **Call.** One `rembg.remove(image, session=session)` per image. No alpha matting, no `post_process_mask`. Image decoding is not timed.
- **Process layout.** One subprocess for each model and thread setting. It loads the model, runs one warm-up inference (discarded), then runs all 20 images 3 times.
- **Time.** Wall time of each call. Process CPU time of each call is in the raw files.
- **Memory.** A sampler thread reads the process RSS every 10 ms. The per-image peak is the maximum over the 3 repeats. The ONNX Runtime memory arena grows over the first calls (one test: 7.7 GB on the first call, 12.1 GB by the third), so a single call under-reports. The process peak is `ru_maxrss` at exit.
- **Settings.** `all`: `OMP_NUM_THREADS` unset (ONNX Runtime default). `8` and `4`: `OMP_NUM_THREADS` set. `lean`: 4 threads with `enable_cpu_mem_arena = False` and `enable_mem_pattern = False`.
- **Load.** Other agents used the same Mac during the runs. The 1-minute load average was 2 to 8 on 16 cores (`loadavg_*` in the raw files). Treat times as indicative.
- **Mask.** Subject = alpha above 127. Mask area is the subject share of the image. The WP-3.5 guard (area under 5% or over 95%) was applied. The IoU between the two models' masks flags images to inspect.
- **Grading.** The agent graded, not the user. The agent looked at `results/sheets/<image>.jpg`: original, then each model on a light backdrop (top row) and on a dark backdrop (bottom row), 400 px tiles. Fine edge detail (single hairs, fur tips) is not visible at this size and was not graded. Rubric (also in `results/grades.json`):

| Grade | Meaning |
| --- | --- |
| 5 | Catalog-ready as is. |
| 4 | Small defect that the cleanup step in WP-3.5 removes without touching the subject (specks, light haze, small interior holes, soft edge). Also the cap when a mannequin or stand stays in the cut-out. |
| 3 | Visible defect that cleanup does not fix: a second object or a chunk of background kept, or a small part of the subject clipped. |
| 2 | Large defect: a major part of the item is missing, or a large area of background is kept. |
| 1 | Failure: subject lost or wrong subject. The mask guard would trip. |

## Result

### Models

| | `birefnet-general-lite` | `isnet-general-use` |
| --- | --- | --- |
| File | `BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx` | `isnet-general-use.onnx` |
| Size on disk | 224,005,088 bytes (213.6 MiB) | 178,648,008 bytes (170.4 MiB) |
| MD5 (rembg checks it on download) | `4fab47adc4ff364be1713e97b7e66334` | `fc16ebd8b0c10d971d3513d564d01e29` |
| Code licence | MIT (BiRefNet repository) | Apache-2.0 (DIS repository) |
| Model load | 0.8 s | 0.05 s |
| RSS after load | 0.8 to 1.1 GB | 0.5 GB |

- The sizes in `01` (214 MB and 170 MB) are MiB and match the files.
- The licences are those of the code repositories, read on GitHub on 2026-10-05. The licences of the weights and of their training data were not reviewed. The DIS repository says its DIS5K dataset has separate terms of use. For this personal tool the risk is low; check it before any distribution.
- `rembg.new_session()` and `rembg.remove()` without a session both default to `bria-rmbg` in 2.0.85. The BiRefNet README says the Bria RMBG-2.0 weights are for non-commercial use only. The explicit `model_name` rule in `13` stays.

### Time and memory (20 images, 3 repeats each)

| Model | Setting | Median s | p95 s | Max s | Peak RSS, image max | Process peak (`ru_maxrss`) |
| --- | --- | --- | --- | --- | --- | --- |
| `birefnet-general-lite` | all cores | 2.01 | 2.09 | 2.13 | 13.7 GB | 13.7 GB |
| `birefnet-general-lite` | 8 threads | 2.00 | 2.05 | 2.38 | 13.4 GB | 13.4 GB |
| `birefnet-general-lite` | 4 threads | 2.25 | 2.33 | 2.59 | 13.4 GB | 13.4 GB |
| `birefnet-general-lite` | 4 threads, lean | 2.73 | 2.80 | 2.90 | 11.1 GB | 11.1 GB |
| `isnet-general-use` | all cores | 0.42 | 0.44 | 0.46 | 3.2 GB | 3.2 GB |
| `isnet-general-use` | 8 threads | 0.41 | 0.43 | 0.46 | 3.2 GB | 3.2 GB |
| `isnet-general-use` | 4 threads | 0.42 | 0.43 | 0.45 | 3.2 GB | 3.2 GB |
| `isnet-general-use` | 4 threads, lean | 0.44 | 0.45 | 0.47 | 2.5 GB | 2.5 GB |

(1 GB = 1024 MiB; the raw files give MiB. Median = median of the 20 per-image medians. p95 and max = over all 60 timed calls.)

- **Memory is the constraint.** `birefnet-general-lite` peaks at 13.7 GB for a 224 MB model file, about 65 times the file. The cause is the activations of the 1024 x 1024 network input; the peak does not depend on the photo size. `isnet-general-use` peaks at 3.2 GB, 19 times its file.
- At 4 threads, `birefnet-general-lite` needs 5.3 times the time and 4.2 times the memory of `isnet-general-use`.
- Threads change little: 4 threads cost 12% wall time for `birefnet-general-lite` and nothing measurable for `isnet-general-use`. CPU time per image at 4 threads is 6.7 s and 1.6 s.
- Turning the memory arena off cuts the `birefnet-general-lite` peak by 17% (13.4 to 11.1 GB at 4 threads) for 21% more time, and the `isnet-general-use` peak by 20% (3.2 to 2.5 GB) at no time cost. One test with graph optimization also off gave about 9 to 10 GB for `birefnet-general-lite`. That test used one image and is not in the table; the graph optimization level is a WP-3.5 tuning choice.
- The first call after load peaks lower than later calls (8.9 GB against 13.4 GB at 4 threads) because the arena grows. Size the container for the later value.
- Times come from an M4 Max. A 4-core x86 box will be slower by a factor that this spike did not measure. Scale with the ratios above, not with these absolute numbers.
- RSS is the macOS figure. A Linux container limit (cgroup) may kill the process where macOS would swap or compress. Not tested.

### Quality (agent grades, 20 images)

| | `birefnet-general-lite` | `isnet-general-use` |
| --- | --- | --- |
| Mean grade | 4.40 | 3.95 |
| Median grade | 5 | 4 |
| Grade 4 or 5 | 17 | 13 |
| Grade 3 | 1 | 6 |
| Grade 2 or lower | 2 | 1 |
| Mean, furniture / shoes / clothing / small objects / cluttered | 5.0 / 5.0 / 4.0 / 4.4 / 3.8 | 4.75 / 3.67 / 3.67 / 4.2 / 3.4 |

Head to head: `birefnet-general-lite` is better on 8 images, `isnet-general-use` on 1, 11 are equal. The grades, with notes, are in `results/grades.json`. The summary is in `results/grades_summary.json`.

Where the models differ:

- `isnet-general-use` keeps pieces of the background: table seams and slivers (Puma, Adidas), dark book spines behind white boots, haze around chair feet, table haze, a photo frame and a tin around a lamp, and stall fragments next to a bag. A 2 px feather and small-hole fill do not remove most of these.
- `isnet-general-use` punches small see-through holes in the duck on the mug. Small-hole fill repairs them.
- `birefnet-general-lite` leaves orange specks of a blurred second shoe above the sneaker (a filter on small connected parts removes them).
- Both models fail on the black leather strap of the watch: `birefnet-general-lite` drops the strap, `isnet-general-use` keeps a see-through ghost. Both grade 2.
- Each model has an item-altering failure: both lose the watch strap, and `birefnet-general-lite` also bites about 14% out of the front of the bag and keeps the holding hand. SHOP-07 ("do not change the shape") does not separate the models.
- Both models keep the mannequin head in all 3 clothing photos, and the wooden stand in the silk jacket photo. Both keep a second chair that stands behind the item (cluttered group).
- `birefnet-general-lite` cuts a tripod lamp from a crowded room and white boots from a strong vignette cleanly. `isnet-general-use` does not.

### Mask guard

- Subject area ranged from 14.5% to 66.9% of the image (median 37%) for `birefnet-general-lite`, and 16.7% to 66.9% (median 39%) for `isnet-general-use`. The 5% and 95% guard fired on 0 of 40 model-image results.
- The guard does **not** fire on blank input. rembg scales the predicted mask to the range 0 to 1 (`(pred - min) / (max - min)`), so a flat image still gives a mask. A 1600 x 1600 flat image (`blank_check.py`) gave a subject area of: white 9.4% and 5.9%, grey 9.4% and 5.9%, black 21.5% and 0.0%, noise 0.0% and 0.0% (`birefnet-general-lite`, then `isnet-general-use`). Only the black and noise cases of `isnet-general-use`, and the noise case of `birefnet-general-lite`, fall under 5%. The WP-3.5 test "mask guard triggers on a blank image" fails with the area rule alone.

### Mask agreement

IoU between the two models' masks: 16 of 20 images are 0.96 or higher. The low ones are market bag 0.69, library lamp 0.86, red chair 0.90 and white boots 0.94. See `results/mask_iou.csv`.

## Decision

- **Default model for `polish`: `birefnet-general-lite`.** It grades better on the cluttered photos that auction lots look like (3.8 against 3.4), on shoes and on clothing, and it has fewer defects that the cleanup step cannot fix. Time is not a problem: 2.3 s for one image at 4 threads, in a background queue.
- **Condition: the worker container gets 16 GB.** The measured peak is 13.7 GB (13.4 GB at 4 or 8 threads). Run one `polish` job at a time. With the ONNX Runtime arena off the peak is 11.1 GB, so 13 GB is enough, at 21% more time. WP-3.5 sets `enable_cpu_mem_arena=False` and `enable_mem_pattern=False` if the box has less than 16 GB for the container.
- **Fallback: `isnet-general-use`** with a 4 GB container (3 GB with the arena off). Use it only if the box cannot give 13 to 16 GB. About a third of its results grade 3 or lower, so it needs "Use original" more often. The worker takes the model name from a setting (`POLISH_MODEL`, default `birefnet-general-lite`) so the choice can change without a code change.
- **The home-box RAM decides, and it is not known.** The user confirms the RAM that the worker can use before WP-3.5. If it is under 13 GB, flip the default to `isnet-general-use`.
- The plan's "lite model fits" assumption was wrong on memory. The file is 214 MB and the peak is 13.7 GB.

Changes to the plan:

- `01-architecture.md`: the rembg row and the Unverified list.
- `13-phase-3.md` WP-3.5: model, container size, concurrency, the mask-guard gap, and the cleanup follow-ups below.
- `21-decisions-and-risks.md`: the rembg risk row, the stated-limitation row, and two Open items (confirm home-box RAM; re-run S6 on the home box).

For WP-3.5 (not decisions, findings):

- Mannequins and stands stay in the cut-out. "Use original" (DEC-09) is the answer.
- A dark item on a dark background (black strap) fails for both models. "Use original" is the answer.
- A filter that drops connected parts smaller than a fraction of the largest part would remove both models' specks and slivers. Do not keep only the largest part: that deletes one shoe of a separated pair.
- The mask guard needs a second check for flat or blank input, for example a minimum standard deviation of the source image.

## WP-3.5 handler check (2026-10-05, same M4 Max)

The polish handler (`python -m saver_worker.handlers.polish`, 4 threads, 1600 px photos, 5 of the 20 S6 images, 2 passes each, no other change to the box) gave:

| Model | Option | Time per image (median, max) | Of which the model | Process peak RSS |
| --- | --- | --- | --- | --- |
| `birefnet-general-lite` | default | 2.5 s, 2.7 s | 2.2 s | 13.7 GB |
| `birefnet-general-lite` | lean (`POLISH_LEAN=on`) | 3.0 s, 3.2 s | 2.7 s | 11.1 GB |
| `isnet-general-use` | default | 0.7 s, 0.9 s | 0.4 s | 3.2 GB |

The first call after the load takes 1.2 to 4 s more. These match the S6 table. The rest of the time is decode, cleanup, composition and PNG encoding (0.3 s). On a blank white 1600 px image `birefnet-general-lite` still gives a mask that covers 9.4% of the image, so the area check alone does not catch it (the handler checks the source first). Not measured: the real home box, and a Docker container at 16 GB and 8 GB (the Colima VM here has 6 GB). Steps are in `21`.

## Follow-ups

- **Re-run on the real home box.** From `spikes/S6`: `uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python -r requirements.txt && .venv/bin/python fetch_images.py && U2NET_HOME=$PWD/.models .venv/bin/python bench.py run --threads 0 4 --lean-threads 4 && .venv/bin/python bench.py analyze`. Record CPU, RAM and OS in the S6 write-up.
- **Test the container limit.** Run the same command in Docker with `--memory=16g` and with `--memory=8g`. In a cgroup the arena may cause an out-of-memory kill instead of shrinking. This was not tested here because the Colima VM runs the shared Supabase stack.
- The licences of the model weights and their training data (DIS5K, BiRefNet training sets) are not reviewed.
- The visual grades are one reader's view at 400 px. If WP-3.5 changes the model, grade again with the final cleanup step applied.
