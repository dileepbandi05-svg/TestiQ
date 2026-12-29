package endpoints;

import framework.Endpoint;

public final class HomeEndpoints {
  public static final Endpoint HOME = Endpoint.get("/").open();

  private HomeEndpoints() {}
}
