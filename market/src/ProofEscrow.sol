// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Pay-on-proof escrow for agent work.
///
/// A client locks HBAR for a task. zerd runs the task, then the zerd verifier key signs the result.
/// The money moves only when that signature checks out:
///
///   verdict = true  -> the agent is paid
///   verdict = false -> the client is refunded
///
/// Example: post("fix-42", agent, keccak(issue), deadline) with 5 HBAR. zerd finishes with every check green,
/// signs (this contract, "fix-42", receiptHash, true), anyone submits it, the agent receives 5 HBAR.
/// If nobody settles before the deadline, the client can pull the money back.
contract ProofEscrow {
    struct Task {
        address payer;
        address agent;
        uint256 amount;
        bytes32 taskHash; // keccak of the issue text, so the task can't be swapped after the money is locked
        uint64 deadline;
        bool settled;
    }

    /// The key that signs receipts. In the demo this is the zerd runner; swap it for a multisig or a governed account.
    address public immutable verifier;
    mapping(bytes32 => Task) public tasks;

    event Posted(bytes32 indexed id, address indexed payer, address indexed agent, uint256 amount, bytes32 taskHash);
    event Settled(bytes32 indexed id, bool paid, bytes32 receiptHash);

    error Exists();
    error Unknown();
    error AlreadySettled();
    error BadSignature();
    error TooEarly();
    error SendFailed();

    constructor(address _verifier) {
        verifier = _verifier;
    }

    function post(bytes32 id, address agent, bytes32 taskHash, uint64 deadline) external payable {
        if (tasks[id].payer != address(0)) revert Exists();
        tasks[id] = Task(msg.sender, agent, msg.value, taskHash, deadline, false);
        emit Posted(id, msg.sender, agent, msg.value, taskHash);
    }

    /// What the verifier signs. Binds the contract and the task id so a signature can't be replayed elsewhere.
    function digest(bytes32 id, bytes32 receiptHash, bool verdict) public view returns (bytes32) {
        return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", keccak256(abi.encode(address(this), block.chainid, id, receiptHash, verdict))));
    }

    /// Anyone can submit the verifier's signed verdict, so the agent doesn't need to trust the client to settle.
    function settle(bytes32 id, bytes32 receiptHash, bool verdict, uint8 v, bytes32 r, bytes32 s) external {
        Task storage t = tasks[id];
        if (t.payer == address(0)) revert Unknown();
        if (t.settled) revert AlreadySettled();
        if (ecrecover(digest(id, receiptHash, verdict), v, r, s) != verifier) revert BadSignature();
        t.settled = true;
        emit Settled(id, verdict, receiptHash);
        _send(verdict ? t.agent : t.payer, t.amount);
    }

    /// Escape hatch: if the verifier never answers, the client gets the money back after the deadline.
    function reclaim(bytes32 id) external {
        Task storage t = tasks[id];
        if (t.payer == address(0)) revert Unknown();
        if (t.settled) revert AlreadySettled();
        if (block.timestamp < t.deadline) revert TooEarly();
        t.settled = true;
        emit Settled(id, false, bytes32(0));
        _send(t.payer, t.amount);
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert SendFailed();
    }
}
