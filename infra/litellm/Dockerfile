FROM ghcr.io/berriai/litellm:v1.113.4

WORKDIR /app

COPY config.yaml /app/config.yaml

ENV PORT=4000
EXPOSE 4000

# The base image ships the `litellm` CLI. Override its entrypoint so the port
# can follow the platform-provided PORT variable.
ENTRYPOINT []
CMD ["sh", "-c", "exec litellm --config /app/config.yaml --host 0.0.0.0 --port ${PORT:-4000} --num_workers 1"]
