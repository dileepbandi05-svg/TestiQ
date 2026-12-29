FROM python:3.13-slim-bookworm
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
COPY ai-engine/requirements.txt ./
RUN pip install --no-cache-dir --disable-pip-version-check --root-user-action=ignore --require-hashes -r requirements.txt
COPY ai-engine/qorvex_ai/ ./qorvex_ai/
RUN useradd --system --uid 10001 engine && install -d -o engine -m 1777 /tmp
USER engine
EXPOSE 8000
CMD ["uvicorn", "--factory", "qorvex_ai.app:main", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
