// Everything the site uses in AWS: website, API, data and the editors' logins.
import { fileURLToPath } from 'node:url';
import { CfnOutput, Duration, RemovalPolicy, Stack, aws_apigatewayv2 as apigw, aws_apigatewayv2_authorizers as authorizers,
  aws_apigatewayv2_integrations as integrations, aws_certificatemanager as acm, aws_cloudfront as cloudfront, aws_cloudfront_origins as origins,
  aws_cognito as cognito, aws_dynamodb as dynamodb, aws_lambda as lambda, aws_lambda_nodejs as nodejs, aws_logs as logs, aws_s3 as s3,
  aws_s3_deployment as deployment } from 'aws-cdk-lib';
import { csp } from './csp.js';

const file = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

export class TreeStack extends Stack {
  constructor(scope, id, { editors = [], domain, certificateArn, emailDomain, emailFrom, ...props }) {
    super(scope, id, props);
    const keep = { removalPolicy: RemovalPolicy.RETAIN }; // deleting the stack never deletes people or logins

    // ---- data
    const table = new dynamodb.TableV2(this, 'Data', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING }, sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true }, deletionProtection: true, ...keep,
    });

    // ---- logins: only the editors listed in the settings, no sign-up.
    // The sender's domain is verified in SES by the Receipts stack; it is only used here by name.
    const pool = new cognito.UserPool(this, 'Editors', {
      selfSignUpEnabled: false, signInAliases: { email: true }, signInCaseSensitive: false, deletionProtection: true, ...keep,
      passwordPolicy: { minLength: 10, requireDigits: false, requireLowercase: false, requireUppercase: false, requireSymbols: false, tempPasswordValidity: Duration.days(30) },
      ...(emailFrom && { email: cognito.UserPoolEmail.withSES({ fromEmail: emailFrom, fromName: 'Farah Family Tree', sesRegion: this.region, sesVerifiedDomain: emailDomain }) }),
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      userInvitation: { emailSubject: 'Farah Family Tree', emailBody: `${domain ? `https://${domain}<br>` : ''}Your Farah Family Tree login is {username} and your temporary password is {####}` },
    });
    const client = pool.addClient('App', {
      authFlows: { userPassword: true }, disableOAuth: true, preventUserExistenceErrors: true, enableTokenRevocation: true,
      accessTokenValidity: Duration.hours(1), idTokenValidity: Duration.hours(1), refreshTokenValidity: Duration.days(180),
    });
    // Creating a login emails its password, so this waits until the site has its address.
    if (domain) editors.forEach((email, i) => new cognito.CfnUserPoolUser(this, `Editor${i}`, {
      userPoolId: pool.userPoolId, username: email, desiredDeliveryMediums: ['EMAIL'],
      userAttributes: [{ name: 'email', value: email }, { name: 'email_verified', value: 'true' }],
    }));

    // ---- server
    const api = new nodejs.NodejsFunction(this, 'Api', {
      entry: file('server/lambda.ts'), handler: 'handler', runtime: lambda.Runtime.NODEJS_24_X, architecture: lambda.Architecture.ARM_64,
      memorySize: 1024, timeout: Duration.seconds(15), depsLockFilePath: file('package-lock.json'), projectRoot: file('.'),
      bundling: { format: nodejs.OutputFormat.ESM, minify: true, target: 'node24', bundleAwsSDK: true, mainFields: ['module', 'main'],
        banner: "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" },
      logGroup: new logs.LogGroup(this, 'ApiLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY }),
      environment: { TABLE: table.tableName },
    });
    table.grantReadWriteData(api);

    // Everybody can read the tree; every other request needs a login.
    const http = new apigw.HttpApi(this, 'Http', {
      createDefaultStage: false,
      defaultAuthorizer: new authorizers.HttpUserPoolAuthorizer('Login', pool, { userPoolClients: [client] }),
    });
    const integration = new integrations.HttpLambdaIntegration('ToApi', api);
    http.addRoutes({ path: '/api/{proxy+}', methods: [apigw.HttpMethod.GET], integration, authorizer: new apigw.HttpNoneAuthorizer() });
    http.addRoutes({ path: '/api/{proxy+}', methods: [apigw.HttpMethod.POST, apigw.HttpMethod.PATCH, apigw.HttpMethod.DELETE], integration });
    http.addStage('Live', { stageName: '$default', autoDeploy: true, throttle: { rateLimit: 20, burstLimit: 40 } });

    // ---- website, with the API under the same address
    const web = new s3.Bucket(this, 'Web', { blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, removalPolicy: RemovalPolicy.DESTROY, autoDeleteObjects: true });
    const site = new cloudfront.Distribution(this, 'Site', {
      defaultRootObject: 'index.html',
      ...(domain && { domainNames: [domain], certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', certificateArn),
        minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021 }),
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(web), viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: new cloudfront.ResponseHeadersPolicy(this, 'Headers', { securityHeadersBehavior: {
          contentSecurityPolicy: { contentSecurityPolicy: csp({ cognito: `https://cognito-idp.${this.region}.amazonaws.com` }), override: true },
          contentTypeOptions: { override: true },
          strictTransportSecurity: { accessControlMaxAge: Duration.days(365), override: true },
          referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
        } }),
      },
      additionalBehaviors: { '/api/*': {
        origin: new origins.HttpOrigin(`${http.apiId}.execute-api.${this.region}.amazonaws.com`),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY, allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED, originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      } },
    });
    new deployment.BucketDeployment(this, 'WebFiles', {
      destinationBucket: web, distribution: site, distributionPaths: ['/*'], memoryLimit: 256,
      sources: [deployment.Source.asset(file('www'), { exclude: ['js/aws.js'] }),
        deployment.Source.data('js/aws.js', `window.FARAH_AWS = { region: '${this.region}', clientId: '${client.userPoolClientId}' };\n`)],
      cacheControl: [deployment.CacheControl.noCache()],
    });

    new CfnOutput(this, 'Address', { value: `https://${domain ?? site.distributionDomainName}` });
    new CfnOutput(this, 'CloudFront', { value: site.distributionDomainName });
    new CfnOutput(this, 'TableName', { value: table.tableName });
  }
}
