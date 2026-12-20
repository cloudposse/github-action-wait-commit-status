const core = require('@actions/core');
const github = require('@actions/github');
const repoToken = core.getInput('token');
const client = github.getOctokit(repoToken);

client.hook.error('request', error => {
    if (error.status === 409) {
        throw new Error('HTTP 409 while listing commit statuses', { cause: error });
    }
    throw error;
});

const check_retry_count = core.getInput('check-retry-count');
const check_retry_interval = core.getInput('check-retry-interval');

async function findLatestStatus(owner, repo, ref, context) {
    const pages = client.paginate.iterator(client.rest.repos.listCommitStatusesForRef, {
        owner, repo, ref, per_page: 100,
    });
    for await (const { data } of pages) {
        const status = data.find(item => item.context === context);
        if (status) return status;
    }
}

async function waitForCommitStatus(owner, repo, commitSha, statusContext, lookup, options = {}) {
    const { retryCount = 10, retryInterval = 5000 } = options;

    let attemptCount = 0;

    while (true) {
        const matchingStatus = await findLatestStatus(owner, repo, commitSha, statusContext);
        if (matchingStatus && matchingStatus.state === lookup) {
            console.log(`Commit status "${statusContext}" is now a success.`);
            return true;
        }

        if (attemptCount >= retryCount) {
            console.log(`Exceeded maximum retry count. Exiting...`);
            return false;
        }

        attemptCount++;

        console.log(`Waiting for commit status "${statusContext}" to become a success...`);

        await new Promise((resolve) => setTimeout(resolve, retryInterval));
    }
}


const main = async function() {
    try {
        // Usage
        const repository = core.getInput('repository');
        const sha = core.getInput('sha');
        const status = core.getInput('status');
        const expected_state = core.getInput('expected_state');

        const options = {
            retryCount: check_retry_count, // Retry 5 times before giving up
            retryInterval: 1000 * check_retry_interval // Convert from seconds to milliseconds
        };

        owner = repository.split("/")[0]
        repo = repository.split("/")[1]

        const test = await waitForCommitStatus(owner, repo, sha, status, expected_state, options)
            .then((result) => {
                console.log("Done waiting.");
                if (result) {
                    process.exit(0)
                }
                process.exit(1)
            })
            .catch((error) => {
                console.error("Error:", error);
                process.exit(1); // Exit with status code 1
            });

    } catch (error) {
        core.setFailed(error.message);
    }
}

main()

