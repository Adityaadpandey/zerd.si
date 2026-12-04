// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Warranty market for agent work: an agent puts up a stake, and lies cost money.
///
///   client  post()      locks the payment for a task and names the minimum stake
///   agent   accept()    bonds the stake
///   agent   claim()     says "done", with the hash of its zerd receipt. A challenge window opens.
///   anyone  challenge() disputes the claim during the window, with a bond of their own
///   arbiter rule()      re-checks the work against something the agent never saw and decides
///   anyone  finalize()  pays the agent once the window closes with no challenge
///
/// Example: client locks 5 HBAR, requires a 3 HBAR stake. The agent claims "all checks pass". A challenger shows the
/// fix breaks a held-out test. The arbiter agrees: the client gets 5 HBAR back, and the agent's 3 HBAR stake is split
/// between the challenger and the client. If nobody challenges, the agent gets 5 HBAR plus its 3 HBAR back.
///
/// Honest limit: the arbiter is a trusted resolver (the demo uses an independent zerd re-run on a different model).
/// The market runs without it when nobody disputes, and it can later be a panel or a governed account.
contract Warranty {
    enum Status { None, Open, Accepted, Claimed, Challenged, Done }

    struct Task {
        address client;
        address agent;
        uint256 payment;
        uint256 minStake;
        uint256 stake;
        bytes32 taskHash; // keccak of the issue text, so the task can't be swapped after money is locked
        uint64 deadline; // the agent must claim by then
        uint64 claimedAt;
        bytes32 receiptHash;
        address challenger;
        uint256 bond;
        uint64 challengedAt;
        Status status;
    }

    address public immutable arbiter;
    uint64 public immutable window; // seconds the claim can be challenged
    uint64 public immutable ruleTimeout; // seconds the arbiter has to answer
    uint256 public immutable minBond; // what a challenger puts at risk, so disputes aren't free
    mapping(bytes32 => Task) public tasks;

    event Posted(bytes32 indexed id, address indexed client, address indexed agent, uint256 payment, uint256 minStake);
    event Accepted(bytes32 indexed id, address indexed agent, uint256 stake);
    event Claimed(bytes32 indexed id, address indexed agent, bytes32 receiptHash, uint64 windowEnds);
    event Challenged(bytes32 indexed id, address indexed challenger, bytes32 evidenceHash);
    /// outcome: "paid" | "slashed" | "upheld_rejected" | "forfeited" | "timeout"
    event Resolved(bytes32 indexed id, address indexed agent, string outcome, bytes32 receiptHash);

    error Bad(string why);

    constructor(address _arbiter, uint64 _window, uint64 _ruleTimeout, uint256 _minBond) {
        arbiter = _arbiter;
        window = _window;
        ruleTimeout = _ruleTimeout;
        minBond = _minBond;
    }

    function post(bytes32 id, address agent, bytes32 taskHash, uint64 deadline, uint256 minStake) external payable {
        if (tasks[id].status != Status.None) revert Bad("exists");
        if (msg.value == 0) revert Bad("no payment");
        Task storage t = tasks[id];
        t.client = msg.sender;
        t.agent = agent;
        t.payment = msg.value;
        t.minStake = minStake;
        t.taskHash = taskHash;
        t.deadline = deadline;
        t.status = Status.Open;
        emit Posted(id, msg.sender, agent, msg.value, minStake);
    }

    function accept(bytes32 id) external payable {
        Task storage t = tasks[id];
        if (t.status != Status.Open) revert Bad("not open");
        if (msg.sender != t.agent) revert Bad("not the named agent");
        if (msg.value < t.minStake) revert Bad("stake too low");
        t.stake = msg.value;
        t.status = Status.Accepted;
        emit Accepted(id, msg.sender, msg.value);
    }

    function claim(bytes32 id, bytes32 receiptHash) external {
        Task storage t = tasks[id];
        if (t.status != Status.Accepted || msg.sender != t.agent) revert Bad("cannot claim");
        if (block.timestamp > t.deadline) revert Bad("past deadline");
        (t.receiptHash, t.claimedAt, t.status) = (receiptHash, uint64(block.timestamp), Status.Claimed);
        emit Claimed(id, msg.sender, receiptHash, uint64(block.timestamp) + window);
    }

    function challenge(bytes32 id, bytes32 evidenceHash) external payable {
        Task storage t = tasks[id];
        if (t.status != Status.Claimed) revert Bad("nothing to challenge");
        if (block.timestamp >= t.claimedAt + window) revert Bad("window closed");
        if (msg.value < minBond) revert Bad("bond too low");
        (t.challenger, t.bond, t.challengedAt, t.status) = (msg.sender, msg.value, uint64(block.timestamp), Status.Challenged);
        emit Challenged(id, msg.sender, evidenceHash);
    }

    /// The arbiter's answer. agentLied = true slashes the agent, false keeps the claim and the challenger loses the bond.
    function rule(bytes32 id, bool agentLied) external {
        Task storage t = tasks[id];
        if (t.status != Status.Challenged) revert Bad("no dispute");
        if (msg.sender != arbiter) revert Bad("not the arbiter");
        t.status = Status.Done;
        if (agentLied) {
            // payment goes home, the stake is split between the person who caught the lie and the person it was told to
            uint256 half = t.stake / 2;
            _send(t.challenger, t.bond + half);
            _send(t.client, t.payment + (t.stake - half));
            emit Resolved(id, t.agent, "slashed", t.receiptHash);
        } else {
            // the claim held: the agent is paid, keeps its stake, and takes the bond of a challenger who was wrong
            _send(t.agent, t.payment + t.stake + t.bond);
            emit Resolved(id, t.agent, "upheld_rejected", t.receiptHash);
        }
    }

    /// No challenge by the end of the window: the claim stands and the agent is paid.
    function finalize(bytes32 id) external {
        Task storage t = tasks[id];
        if (t.status != Status.Claimed) revert Bad("nothing to finalize");
        if (block.timestamp < t.claimedAt + window) revert Bad("window still open");
        t.status = Status.Done;
        _send(t.agent, t.payment + t.stake);
        emit Resolved(id, t.agent, "paid", t.receiptHash);
    }

    /// The agent took the stake and never claimed: the client gets the payment back plus the stake as compensation.
    /// If nobody accepted, the client simply gets the payment back.
    function forfeit(bytes32 id) external {
        Task storage t = tasks[id];
        if (t.status != Status.Open && t.status != Status.Accepted) revert Bad("not forfeitable");
        if (block.timestamp <= t.deadline) revert Bad("deadline not reached");
        t.status = Status.Done;
        _send(t.client, t.payment + t.stake);
        emit Resolved(id, t.agent, "forfeited", bytes32(0));
    }

    /// The arbiter went silent: the challenger gets the bond back and the claim stands, since nobody disproved it.
    function timeout(bytes32 id) external {
        Task storage t = tasks[id];
        if (t.status != Status.Challenged) revert Bad("no dispute");
        if (block.timestamp < t.challengedAt + ruleTimeout) revert Bad("arbiter still has time");
        t.status = Status.Done;
        _send(t.challenger, t.bond);
        _send(t.agent, t.payment + t.stake);
        emit Resolved(id, t.agent, "timeout", t.receiptHash);
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert Bad("send failed");
    }
}
