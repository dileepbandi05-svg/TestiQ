Feature: The application answers

  @smoke @sanity
  Scenario: The start page can be opened
    When the request "GET /" is sent
    Then the status is 200
