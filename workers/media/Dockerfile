FROM python:3.12-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY pyproject.toml ./
COPY spinoffly_media ./spinoffly_media
RUN pip install --no-cache-dir .

# Runs as a non-root user; scratch files go to /tmp and are removed after each job.
RUN useradd --create-home worker
USER worker

CMD ["spinoffly-worker"]
