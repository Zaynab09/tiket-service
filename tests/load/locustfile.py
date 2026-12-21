import os

from locust import HttpUser, task


class SeatBuyer(HttpUser):
    def on_start(self) -> None:
        self.client.verify = os.getenv("REQUESTS_CA_BUNDLE") or True

    @task
    def reserve_first_seat(self) -> None:
        with self.client.post("/bookings", json={"seat_id": 1}, timeout=30,
                              catch_response=True) as response:
            if response.status_code in (201, 409):
                response.success()
            else:
                response.failure(f"Unexpected HTTP status {response.status_code}")
