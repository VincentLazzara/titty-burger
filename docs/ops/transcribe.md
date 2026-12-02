# Transcribe handler (video to text)

The `transcribe` queue runs yt-dlp, ffmpeg and faster-whisper on the home box. Format and failure table: `docs/dev-plan/03-jobs-storage-accounts.md`, "Transcribe output".

## Update yt-dlp every month

Sites change, and old yt-dlp versions stop working (a job then fails with "The server could not read this video").

1. Set the new exact version in `worker/pyproject.toml` (`yt-dlp[default]==<version>`; the newest is on pypi.org/project/yt-dlp), then run `uv --directory worker lock`.
2. `make test-worker` (no network) and `make test-worker-slow` (a public-domain clip and the first YouTube video).
3. Record the version in `docs/dev-plan/progress.md` (WP-4.3 notes), then `docker compose up -d --build` on the home box.

## Settings (worker env file)

- `TRANSCRIBE_MODEL` (default `small`): must be a model in the image. Add models with the build argument `WHISPER_MODELS="small medium"`; the models are downloaded at build time and the container runs with `HF_HUB_OFFLINE=1`.
- `TRANSCRIBE_THREADS` (default 0, the library default).
- `TRANSCRIBE_BACKEND` (default `local`). `hosted` is off: it has no implementation and sends no audio.

## Limits

- Speech path: audio of at most 3 h; about 1 GB of RAM for the samples and 1.5 GB for the model (`small`, int8). Time: about 13 minutes of audio in 1 m 42 s on 8 threads.
- Time limits per job: 2 min to read a video page or captions, 30 min to download audio, 20 min for ffmpeg, 4 h for speech recognition.
- The job directory (`/tmp`, a tmpfs in the container) is removed at the end, audio included.
- Stored videos (WP-10.60, ADR-0020): the job streams the saved file (at most 200 MiB from the clients, 256 MiB Storage limit) into the job directory, so the tmpfs needs room for one file per running transcribe job besides the audio. ffprobe (in the `ffmpeg` package) reads the duration within the 2 min probe limit; yt-dlp is not used.
