## Purpose

Expose the number of accumulated price-forecast training samples via the status endpoint, so clients can show how far cold-start training has progressed.

## Requirements

### Requirement: Training sample count in status endpoint
The `GET /api/price-forecast/status` endpoint SHALL return the current count of accumulated training samples.

#### Scenario: Sample count returned
- **WHEN** the status endpoint is called
- **THEN** the response SHALL include a `training_samples_count` integer field representing the total number of rows in the `price_forecasts` table

#### Scenario: No samples yet
- **WHEN** no rows exist in `price_forecasts`
- **THEN** `training_samples_count` SHALL be `0`
