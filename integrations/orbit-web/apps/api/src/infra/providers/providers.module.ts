// THE PROVIDERS' OWN APIS (0.9.0, ADR 0067), asked with the sign-in each request names: GitHub's and Azure DevOps's, through
// their CLIs -- one way out to each for everybody who asks it for something, whichever module they are of.
import { Module } from "@nestjs/common";
import { AzTransport } from "./az.transport.js";
import { AzureChecksApi } from "./azure-checks.api.js";
import { AzureDevOpsApi } from "./azure-devops.api.js";
import { GhTransport } from "./gh.transport.js";
import { GitHubChecksApi } from "./github-checks.api.js";
import { GitHubApi } from "./github.api.js";

const PROVIDERS = [GhTransport, AzTransport, GitHubApi, GitHubChecksApi, AzureDevOpsApi, AzureChecksApi];

@Module({ providers: PROVIDERS, exports: PROVIDERS })
export class ProvidersModule {}
