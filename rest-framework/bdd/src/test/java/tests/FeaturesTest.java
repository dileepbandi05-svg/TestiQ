package tests;

import framework.FeatureTests;
import io.cucumber.testng.CucumberOptions;

@CucumberOptions(features = "src/test/resources/features", glue = {"framework", "steps"})
public class FeaturesTest extends FeatureTests {}
