const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const skills = path.resolve(__dirname, '..', 'resources', 'skills');

function readSkill(name, platform) {
    return fs.readFileSync(path.join(skills, name, platform, 'SKILL.md'), 'utf8');
}

function codeBlocks(document, language) {
    return [...document.matchAll(new RegExp('```' + language + '\\r?\\n([\\s\\S]*?)```', 'g'))].map(
        (match) => match[1].trim()
    );
}

function dotnet(args, cwd, env) {
    const result = spawnSync(process.env.DOTNET_BINARY || 'dotnet', args, {
        cwd,
        env,
        encoding: 'utf8',
        timeout: 240000,
        windowsHide: true,
    });
    assert.equal(
        result.status,
        0,
        `dotnet ${args.join(' ')} failed. Install the .NET 10 SDK and .NET 8 runtime.\n` +
            `${result.error || ''}\n${result.stdout}\n${result.stderr}`
    );
    return result.stdout;
}

test('no bundled skill directs custom-code output to the .NET 8 folder', () => {
    const offenders = [];
    for (const name of fs.readdirSync(skills)) {
        const dir = path.join(skills, name);
        if (!fs.statSync(dir).isDirectory()) {
            continue;
        }
        for (const platform of fs.readdirSync(dir)) {
            const file = path.join(dir, platform, 'SKILL.md');
            if (
                fs.existsSync(file) &&
                /lib[\\/]custom[\\/]net8\b/.test(fs.readFileSync(file, 'utf8'))
            ) {
                offenders.push(path.relative(skills, file));
            }
        }
    }
    assert.deepEqual(offenders, [], 'Use lib/custom/net10.0/ for modern custom code');
});

for (const platform of ['biztalk', 'mulesoft', 'tibco']) {
    const skill = readSkill('dotnet-local-functions-logic-apps', platform);
    const scaffold = readSkill('scaffold-logic-apps-project', platform);
    const deployment = readSkill('cloud-deployment-and-testing', platform);
    const projects = codeBlocks(skill, 'xml').filter((xml) =>
        xml.includes('<TargetFramework>net10.0</TargetFramework>')
    );

    test(`${platform}: local and cloud settings select the .NET 10 custom-code worker`, () => {
        assert.equal(projects.length, 2, 'Both modern project templates must target .NET 10');
        assert.equal(
            projects[0],
            projects[1],
            'The complete example must match the project template'
        );
        for (const document of [skill, scaffold]) {
            const block = codeBlocks(document, 'json').find((json) =>
                json.includes('"FUNCTIONS_WORKER_RUNTIME"')
            );
            const settings = block && JSON.parse(block);
            assert.ok(settings, 'A local runtime settings example is required');
            assert.equal(settings.Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION, 'net10.0');
            assert.equal(settings.Values.FUNCTIONS_WORKER_RUNTIME, 'dotnet');
            assert.equal(settings.Values.FUNCTIONS_INPROC_NET8_ENABLED, '1');
        }
        assert.match(deployment, /name: 'LOGIC_APPS_CUSTOMCODE_DOTNETVERSION', value: 'net10\.0'/);
        assert.match(deployment, /name: 'FUNCTIONS_INPROC_NET8_ENABLED', value: '1'/);
        assert.match(deployment, /name: 'FUNCTIONS_WORKER_RUNTIME', value: 'dotnet'/);
    });

    test(
        `${platform}: custom code compiles, publishes metadata, and executes`,
        { timeout: 300000 },
        () => {
            const workspace = fs.mkdtempSync(path.join(os.tmpdir(), `custom-code-${platform}-`));
            try {
                const functions = path.join(workspace, 'Functions');
                const logicApp = path.join(workspace, 'my-logicapp');
                const runner = path.join(workspace, 'Runner');
                for (const directory of [functions, logicApp, runner]) {
                    fs.mkdirSync(directory);
                }
                const env = {
                    ...process.env,
                    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
                    DOTNET_NOLOGO: '1',
                };
                // Pin the SDK major even on machines that also have a newer SDK installed.
                fs.writeFileSync(
                    path.join(workspace, 'global.json'),
                    JSON.stringify({
                        sdk: { version: '10.0.100', rollForward: 'latestFeature' },
                    })
                );
                assert.ok(projects[0], 'The skill must supply a .NET 10 project');
                fs.writeFileSync(path.join(functions, 'Functions.csproj'), projects[0]);
                const example = skill.slice(skill.indexOf('### Example A:'));
                const code = codeBlocks(example, 'csharp')[0];
                assert.ok(code, 'The skill must supply a concrete function example');
                fs.writeFileSync(path.join(functions, 'Functions.cs'), code);
                const workflow = codeBlocks(example, 'json')
                    .map((block) => JSON.parse(block))
                    .find((json) => json.definition?.actions);
                assert.ok(workflow, 'The skill must supply a calling workflow');
                const invocation = Object.values(workflow.definition.actions).find(
                    (action) => action.type === 'InvokeFunction'
                ).inputs;

                dotnet(
                    [
                        'build',
                        'Functions.csproj',
                        '--configuration',
                        'Release',
                        '--nologo',
                        '--verbosity',
                        'minimal',
                        '-p:NuGetAudit=false',
                    ],
                    functions,
                    env
                );

                const dll = path.join(logicApp, 'lib', 'custom', 'net10.0', 'Functions.dll');
                assert.ok(
                    fs.existsSync(dll),
                    'Build must publish the DLL under lib/custom/net10.0'
                );
                assert.ok(
                    fs.existsSync(path.join(path.dirname(dll), 'Microsoft.Extensions.Logging.dll')),
                    'Build must publish the function dependencies alongside its DLL'
                );
                const metadata = JSON.parse(
                    fs.readFileSync(
                        path.join(
                            logicApp,
                            'lib',
                            'custom',
                            invocation.functionName,
                            'function.json'
                        ),
                        'utf8'
                    )
                );
                assert.equal(metadata.Name, invocation.functionName);
                assert.equal(metadata.Language, 'net10.0');
                assert.equal(metadata.ScriptFile, 'Functions.dll');
                for (const parameter of Object.keys(invocation.parameters)) {
                    assert.ok(
                        metadata.InputSchema.properties[parameter],
                        `Missing input ${parameter}`
                    );
                }
                assert.ok(metadata.OutputSchema.properties.ZipCode);
                assert.ok(metadata.OutputSchema.properties.CurrentWeather);

                // Load the published assembly, not a second compilation of the example.
                fs.writeFileSync(
                    path.join(runner, 'Runner.csproj'),
                    `
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net10.0</TargetFramework><OutputType>Exe</OutputType></PropertyGroup>
  <ItemGroup>
    <Reference Include="Functions"><HintPath>${dll}</HintPath></Reference>
    <PackageReference Include="Microsoft.Extensions.Logging.Abstractions" Version="10.0.0" />
  </ItemGroup>
</Project>`
                );
                fs.writeFileSync(
                    path.join(runner, 'Program.cs'),
                    `
using System;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
var function = new test.Functions(NullLoggerFactory.Instance);
var input = JsonDocument.Parse(System.IO.File.ReadAllText(args[0])).RootElement;
var result = await function.Run(input.GetProperty("zipCode").GetInt32(),
    input.GetProperty("temperatureScale").GetString());
Console.WriteLine(JsonSerializer.Serialize(result));
`
                );
                for (const temperatureScale of ['Celsius', 'Fahrenheit']) {
                    const parameters = { ...invocation.parameters, temperatureScale };
                    const input = path.join(runner, 'input.json');
                    fs.writeFileSync(input, JSON.stringify(parameters));
                    const output = dotnet(
                        [
                            'run',
                            '--project',
                            'Runner.csproj',
                            '--configuration',
                            'Release',
                            '-p:NuGetAudit=false',
                            '--',
                            input,
                        ],
                        runner,
                        env
                    );
                    const result = JSON.parse(output.trim().split(/\r?\n/).at(-1));
                    assert.equal(result.ZipCode, parameters.zipCode);
                    assert.ok(result.CurrentWeather.endsWith(` ${temperatureScale}`));
                    const temperature = Number(result.CurrentWeather.match(/is (\d+)/)?.[1]);
                    const [min, max] = temperatureScale === 'Celsius' ? [1, 30] : [40, 90];
                    assert.ok(temperature >= min && temperature < max, result.CurrentWeather);
                    assert.equal(
                        result.DayLow,
                        `The low for the day is ${temperature - 10} ${temperatureScale}`
                    );
                    assert.equal(
                        result.DayHigh,
                        `The high for the day is ${temperature + 10} ${temperatureScale}`
                    );
                }
            } finally {
                fs.rmSync(workspace, { recursive: true, force: true });
            }
        }
    );
}
