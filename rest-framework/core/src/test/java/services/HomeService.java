package services;

import endpoints.HomeEndpoints;
import framework.ApiService;
import framework.Call;

public class HomeService extends ApiService {
  public Call home() { return to(HomeEndpoints.HOME); }
}
