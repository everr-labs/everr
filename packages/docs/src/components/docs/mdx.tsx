import { Step, Steps } from "fumadocs-ui/components/steps";
import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import { SectionPanels } from "./home";
import { FeatureCard, FeatureGrid } from "./hub";
import { IntegrationGrid } from "./integrations";
import { SignalFlow } from "./signal-flow";

export function getDocsMdxComponents(): MDXComponents {
  return {
    ...defaultMdxComponents,
    FeatureCard,
    FeatureGrid,
    IntegrationGrid,
    SectionPanels,
    SignalFlow,
    Step,
    Steps,
  };
}
