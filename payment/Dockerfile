FROM python:3.12-slim
WORKDIR /srv
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app app
# A named volume copies the owner of /data from the image, so the user can write there.
RUN useradd --system pay && mkdir /data && chown pay /data
USER pay
EXPOSE 9000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "9000"]
