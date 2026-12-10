import { Step, Steps } from "fumadocs-ui/components/steps";
import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import { Flow, FlowStep, Lead, Pillar, Pillars, SectionPanels } from "./home";
import { FeatureCard, FeatureGrid } from "./hub";
import { IntegrationGrid } from "./integrations";
import { SignalFlow } from "./signal-flow";

export function getDocsMdxComponents(): MDXComponents {
  return {
    ...defaultMdxComponents,
    FeatureCard,
    FeatureGrid,
    Flow,
    FlowStep,
    IntegrationGrid,
    Lead,
    Pillar,
    Pillars,
    SectionPanels,
    SignalFlow,
    Step,
    Steps,
  };
}
